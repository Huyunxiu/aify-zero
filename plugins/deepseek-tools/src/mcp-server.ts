import type { JSONRPCMessage, MCPTransport } from "@ai-sdk/mcp";
import type { GenericPluginSessionContext } from "@workspace/shared/plugin";

import {
  DEFAULT_DEEPSEEK_BASE_URL,
  DeepSeekToolsError,
  fetchWebPage,
  searchImages,
  searchWeb,
} from "./client";
import type { DeepSeekClientConfig, DeepSeekFetchLike } from "./client";
import {
  formatImageSearchResults,
  formatWebFetchResult,
  formatWebSearchResults,
} from "./format";

export const DEEPSEEK_TOOLS_CANONICAL_ID = "@aify/deepseek-tools";

const READ_ONLY_WEB_ANNOTATIONS = {
  readOnlyHint: true,
  openWorldHint: true,
} as const;

export const DEEPSEEK_TOOL_DEFINITIONS = [
  {
    name: "deepseek_web_search",
    description:
      "Search the public web via DeepSeek Search API. Supports site:, -site:, exact quotes, lang:, after:, and before: operators.",
    inputSchema: {
      type: "object",
      required: ["query"],
      additionalProperties: false,
      properties: {
        query: {
          type: "string",
          description: "Search query string.",
        },
        count: {
          type: "integer",
          minimum: 1,
          maximum: 20,
          description: "Number of results to return (1-20, default 10).",
        },
        need_content: {
          type: "boolean",
          description:
            "Include extracted page text inline when true (default false).",
        },
        ori_question: {
          type: "string",
          description:
            "Optional original user question to improve semantic ranking.",
        },
      },
    },
    annotations: READ_ONLY_WEB_ANNOTATIONS,
  },
  {
    name: "deepseek_image_search",
    description:
      "Search public web images via DeepSeek Search API using text (text_to_image) or an image URL (image_to_image).",
    inputSchema: {
      type: "object",
      required: ["mode"],
      additionalProperties: false,
      properties: {
        mode: {
          type: "string",
          enum: ["text_to_image", "image_to_image"],
          description: "Search by text prompt or by reference image URL.",
        },
        query: {
          type: "string",
          description: "Search keywords (required for text_to_image).",
        },
        image_url: {
          type: "string",
          description:
            "Public HTTP(S) image URL (required for image_to_image).",
        },
        count: {
          type: "integer",
          minimum: 1,
          maximum: 10,
          description: "Number of image results to return (1-10, default 5).",
        },
      },
    },
    annotations: READ_ONLY_WEB_ANNOTATIONS,
  },
  {
    name: "deepseek_web_fetch",
    description:
      "Fetch a public HTTP(S) web page via DeepSeek Fetch API and return clean Markdown.",
    inputSchema: {
      type: "object",
      required: ["url"],
      additionalProperties: false,
      properties: {
        url: {
          type: "string",
          description: "Public http:// or https:// URL to fetch.",
        },
      },
    },
    annotations: READ_ONLY_WEB_ANNOTATIONS,
  },
] as const;

export interface DeepSeekToolsTransportOptions {
  readonly context: GenericPluginSessionContext;
  readonly fetch?: DeepSeekFetchLike;
  readonly timeoutMs?: number;
}

interface JsonRpcRequest {
  readonly jsonrpc?: string;
  readonly id?: string | number;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
}

function okStructured(text: string, data: unknown) {
  return {
    content: [{ type: "text", text }],
    structuredContent: data,
  };
}

function errResult(message: string) {
  return {
    isError: true,
    content: [{ type: "text", text: message }],
  };
}

/** Resolve DeepSeek client settings from a Built-in Plugin session context. */
export function resolveClientConfigFromContext(
  context: GenericPluginSessionContext,
  overrides?: {
    readonly fetch?: DeepSeekFetchLike;
    readonly timeoutMs?: number;
  }
): DeepSeekClientConfig {
  const apiKey =
    typeof context.secrets?.apiKey === "string" ? context.secrets.apiKey : "";
  const baseURL =
    typeof context.config?.baseURL === "string" &&
    context.config.baseURL.trim().length > 0
      ? context.config.baseURL.trim()
      : DEFAULT_DEEPSEEK_BASE_URL;
  const localization =
    typeof context.config?.localization === "string" &&
    context.config.localization.trim().length > 0
      ? context.config.localization.trim()
      : undefined;

  return {
    apiKey,
    baseURL,
    ...(localization === undefined ? {} : { localization }),
    ...(overrides?.fetch === undefined ? {} : { fetch: overrides.fetch }),
    ...(overrides?.timeoutMs === undefined
      ? {}
      : { timeoutMs: overrides.timeoutMs }),
  };
}

async function callDeepSeekTool(
  config: DeepSeekClientConfig,
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal
) {
  try {
    switch (name) {
      case "deepseek_web_search": {
        const query = typeof args.query === "string" ? args.query : "";
        const count = typeof args.count === "number" ? args.count : undefined;
        const needContent = args.need_content === true;
        const oriQuestion =
          typeof args.ori_question === "string" ? args.ori_question : undefined;
        const results = await searchWeb(config, {
          query,
          ...(count === undefined ? {} : { count }),
          needContent,
          ...(oriQuestion === undefined ? {} : { oriQuestion }),
          ...(signal === undefined ? {} : { signal }),
        });
        return okStructured(formatWebSearchResults(query, results), {
          query,
          results,
        });
      }

      case "deepseek_image_search": {
        const mode =
          args.mode === "image_to_image" ? "image_to_image" : "text_to_image";
        const query = typeof args.query === "string" ? args.query : undefined;
        const imageUrl =
          typeof args.image_url === "string" ? args.image_url : undefined;
        const count = typeof args.count === "number" ? args.count : undefined;
        const results = await searchImages(config, {
          mode,
          ...(query === undefined ? {} : { query }),
          ...(imageUrl === undefined ? {} : { imageUrl }),
          ...(count === undefined ? {} : { count }),
          ...(signal === undefined ? {} : { signal }),
        });
        return okStructured(formatImageSearchResults(results), {
          mode,
          results,
        });
      }

      case "deepseek_web_fetch": {
        const url = typeof args.url === "string" ? args.url : "";
        const result = await fetchWebPage(config, {
          url,
          ...(signal === undefined ? {} : { signal }),
        });
        return okStructured(formatWebFetchResult(result), result);
      }

      default: {
        return errResult(`Unknown tool "${name}".`);
      }
    }
  } catch (error) {
    if (error instanceof DeepSeekToolsError) {
      return errResult(error.message);
    }
    return errResult(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Handle one JSON-RPC 2.0 MCP message for `@aify/deepseek-tools`.
 * Shared between the in-process Built-in Plugin transport and the standalone stdio CLI.
 */
export type DeepSeekJsonRpcResponse =
  | {
      readonly jsonrpc: "2.0";
      readonly id: string | number;
      readonly result: Record<string, unknown>;
    }
  | {
      readonly jsonrpc: "2.0";
      readonly id: string | number;
      readonly error: { readonly code: number; readonly message: string };
    };

export async function handleDeepSeekToolsRpc(
  config: DeepSeekClientConfig,
  message: JsonRpcRequest,
  signal?: AbortSignal
): Promise<DeepSeekJsonRpcResponse | undefined> {
  if (message.id === undefined || message.method === undefined) {
    return undefined;
  }

  switch (message.method) {
    case "initialize": {
      return {
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: {
            name: "deepseek-tools",
            version: "1.0.0",
          },
        },
      };
    }

    case "ping": {
      return { jsonrpc: "2.0", id: message.id, result: {} };
    }

    case "tools/list": {
      return {
        jsonrpc: "2.0",
        id: message.id,
        result: { tools: DEEPSEEK_TOOL_DEFINITIONS },
      };
    }

    case "tools/call": {
      const name =
        typeof message.params?.name === "string" ? message.params.name : "";
      const args =
        message.params?.arguments &&
        typeof message.params.arguments === "object"
          ? (message.params.arguments as Record<string, unknown>)
          : {};
      const result = await callDeepSeekTool(config, name, args, signal);
      return { jsonrpc: "2.0", id: message.id, result };
    }

    default: {
      return {
        jsonrpc: "2.0",
        id: message.id,
        error: {
          code: -32_601,
          message: `Method not found: ${message.method}`,
        },
      };
    }
  }
}

/** In-process MCP transport implementing `@aify/deepseek-tools` over JSON-RPC 2.0. */
export function createDeepSeekToolsTransport(
  options: DeepSeekToolsTransportOptions
): MCPTransport {
  const clientConfig = resolveClientConfigFromContext(options.context, {
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.timeoutMs === undefined
      ? {}
      : { timeoutMs: options.timeoutMs }),
  });

  let closed = false;
  const activeControllers = new Set<AbortController>();
  const controllersById = new Map<string | number, AbortController>();

  const transport: MCPTransport = {
    start(): Promise<void> {
      closed = false;
      return Promise.resolve();
    },
    close(): Promise<void> {
      closed = true;
      for (const controller of activeControllers) {
        controller.abort();
      }
      activeControllers.clear();
      controllersById.clear();
      transport.onclose?.();
      return Promise.resolve();
    },
    send(
      message,
      sendOptions?: { readonly signal?: AbortSignal }
    ): Promise<void> {
      if (closed || !("method" in message)) {
        return Promise.resolve();
      }
      const req = message as JsonRpcRequest;
      if (req.method === "notifications/cancelled") {
        const requestId = req.params?.requestId;
        if (typeof requestId === "string" || typeof requestId === "number") {
          controllersById.get(requestId)?.abort();
        }
        return Promise.resolve();
      }

      const controller = new AbortController();
      activeControllers.add(controller);
      if (req.id !== undefined) {
        controllersById.set(req.id, controller);
      }
      const sendSignal = sendOptions?.signal;
      const onSendAbort = () => {
        controller.abort(sendSignal?.reason);
      };
      if (sendSignal !== undefined) {
        if (sendSignal.aborted) {
          controller.abort(sendSignal.reason);
        } else {
          sendSignal.addEventListener("abort", onSendAbort, { once: true });
        }
      }

      void handleDeepSeekToolsRpc(clientConfig, req, controller.signal)
        .then((response) => {
          if (!closed && response !== undefined) {
            transport.onmessage?.(response as JSONRPCMessage);
          }
        })
        .catch((error: unknown) => {
          if (!closed && req.id !== undefined) {
            transport.onmessage?.({
              jsonrpc: "2.0",
              id: req.id,
              error: {
                code: -32_603,
                message: error instanceof Error ? error.message : String(error),
              },
            });
          }
        })
        .finally(() => {
          if (sendSignal !== undefined) {
            sendSignal.removeEventListener("abort", onSendAbort);
          }
          activeControllers.delete(controller);
          if (
            req.id !== undefined &&
            controllersById.get(req.id) === controller
          ) {
            controllersById.delete(req.id);
          }
        });

      return Promise.resolve();
    },
  };

  return transport;
}
