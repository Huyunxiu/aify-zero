import type { CallToolResult } from "@ai-sdk/mcp";
import type { AttachmentRef } from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import { PLUGIN_VIEW_SNAPSHOT_MAX_BYTES } from "@workspace/shared/plugin";
import type { PluginViewUiRef } from "@workspace/shared/plugin";
import { jsonSchema, tool } from "ai";
import type { Tool } from "ai";

import { DECODE_MAX_BYTES, normalizeImage } from "../attachments/normalize";
import { readAttachment, saveAttachment } from "../attachments/store";
import { attachmentStubText } from "../attachments/text";
import type { ToolOutput } from "../tools/types";
import { truncateContent } from "../utils/truncate";
import type { McpServerConfig } from "./config";
import type { McpToolDefinition } from "./connection";
import type { RuntimeMcpServer } from "./runtime";

/** Maximum text bytes returned from one MCP call; larger outputs stay out of prompt context. */
const MAX_OUTPUT_BYTES = 256 * 1024;

/** Maximum cumulative raw image bytes decoded from one MCP tool result. */
const MCP_IMAGE_DECODE_MAX_BYTES = DECODE_MAX_BYTES;

export type McpContentPartSummary = {
  type: string;
  mimeType?: string;
  bytes?: number;
};

export type McpToolOutputMetadata = {
  serverName: string;
  toolName: string;
  isError: boolean;
  truncated: boolean;
  /** Content parts observed in the MCP response. */
  parts: McpContentPartSummary[];
  /** Lightweight pointer to a Plugin View sidecar snapshot when this tool produces UI. */
  uiRef?: PluginViewUiRef;
};

export type McpToolOutput = ToolOutput<string, McpToolOutputMetadata> & {
  /** Immutable normalized Attachments captured from MCP image parts. */
  attachments?: AttachmentRef[];
};

export type McpAttachmentTarget = {
  readonly sessionDir: string;
  readonly owner: string;
};

/** base64 的字节数：按填充位扣掉，避免把 5 字节算成 6。 */
function base64ByteLength(value: string): number {
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return Math.floor((value.length * 3) / 4) - padding;
}

/** 一行的占位说明，替代没有交给模型的二进制内容。 */
function describePart(part: Record<string, unknown>): {
  line?: string;
  summary: McpContentPartSummary;
} {
  const type = typeof part.type === "string" ? part.type : "unknown";
  const mimeType =
    typeof part.mimeType === "string" ? part.mimeType : undefined;
  const data = typeof part.data === "string" ? part.data : undefined;
  const bytes = data === undefined ? undefined : base64ByteLength(data);

  const size = bytes === undefined ? "" : `, ${bytes} bytes`;
  const mime = mimeType === undefined ? type : mimeType;

  return {
    line: `[${mime}${size}]`,
    summary: { type, mimeType, bytes },
  };
}

/** resource 内容里的文本可以直接给模型；blob 只留摘要。 */
function renderResource(resource: Record<string, unknown>): {
  lines: string[];
  summary: McpContentPartSummary;
} {
  const uri = typeof resource.uri === "string" ? resource.uri : "";
  const mimeType =
    typeof resource.mimeType === "string" ? resource.mimeType : undefined;

  if (typeof resource.text === "string") {
    return {
      lines: [`<resource uri="${uri}">`, resource.text, "</resource>"],
      summary: { type: "resource", mimeType },
    };
  }

  const blob = typeof resource.blob === "string" ? resource.blob : undefined;
  const bytes = blob === undefined ? undefined : base64ByteLength(blob);
  const size = bytes === undefined ? "" : `, ${bytes} bytes`;

  return {
    lines: [`[resource ${uri}${size}]`],
    summary: { type: "resource", mimeType, bytes },
  };
}

type ExtractedImageCandidate = {
  readonly kind: "image" | "resource";
  readonly base64: string;
  readonly name: string;
};

function extractImageCandidate(
  record: Record<string, unknown>,
  server: McpServerConfig,
  definition: McpToolDefinition,
  imageIndex: number
): ExtractedImageCandidate | undefined {
  if (
    record.type === "image" &&
    typeof record.data === "string" &&
    typeof record.mimeType === "string" &&
    record.mimeType.startsWith("image/")
  ) {
    return {
      kind: "image",
      base64: record.data,
      name: `${server.name}:${definition.name}#image-${imageIndex}`,
    };
  }

  if (
    record.type === "resource" &&
    record.resource !== null &&
    typeof record.resource === "object"
  ) {
    const resource = record.resource as Record<string, unknown>;
    if (
      typeof resource.blob === "string" &&
      typeof resource.mimeType === "string" &&
      resource.mimeType.startsWith("image/")
    ) {
      const uri =
        typeof resource.uri === "string" && resource.uri.trim().length > 0
          ? resource.uri
          : `${server.name}:${definition.name}#image-${imageIndex}`;
      return {
        kind: "resource",
        base64: resource.blob,
        name: uri,
      };
    }
  }

  return undefined;
}

/**
 * Convert an MCP tool result into model-facing text and optional immutable Attachments.
 *
 * Text and structured content stay inline (capped at MAX_OUTPUT_BYTES). Image parts
 * (and embedded image resources) are normalized and persisted to session Attachment
 * storage when `attachments` is configured, falling back to one-line summaries when
 * storage is absent, decoding fails, or the cumulative decode budget is exceeded.
 */
async function summarizeResult(
  result: CallToolResult,
  server: McpServerConfig,
  definition: McpToolDefinition,
  sanitize: (text: string) => string,
  attachments?: McpAttachmentTarget
): Promise<McpToolOutput> {
  const lines: string[] = [];
  const parts: McpContentPartSummary[] = [];
  const savedAttachments: AttachmentRef[] = [];
  let decodedImageBytes = 0;
  let imageIndex = 0;

  const content = (result.content ?? []) as Record<string, unknown>[];

  for (const record of content) {
    if (record.type === "text" && typeof record.text === "string") {
      lines.push(record.text);
      parts.push({ type: "text" });
      continue;
    }

    const imageCandidate = extractImageCandidate(
      record,
      server,
      definition,
      imageIndex + 1
    );
    if (imageCandidate !== undefined) {
      imageIndex += 1;
      const estimatedBytes = base64ByteLength(imageCandidate.base64);
      if (
        attachments !== undefined &&
        estimatedBytes > 0 &&
        decodedImageBytes + estimatedBytes <= MCP_IMAGE_DECODE_MAX_BYTES
      ) {
        const rawBytes = new Uint8Array(
          Buffer.from(imageCandidate.base64, "base64")
        );
        if (
          rawBytes.byteLength > 0 &&
          decodedImageBytes + rawBytes.byteLength <= MCP_IMAGE_DECODE_MAX_BYTES
        ) {
          decodedImageBytes += rawBytes.byteLength;
          try {
            const safeName = sanitize(imageCandidate.name);
            const normalized = await normalizeImage(rawBytes);
            const ref = await saveAttachment({
              sessionDir: attachments.sessionDir,
              owner: attachments.owner,
              data: normalized.data,
              mediaType: normalized.mediaType,
              width: normalized.width,
              height: normalized.height,
              ...(normalized.originalDimensions === undefined
                ? {}
                : { originalDimensions: normalized.originalDimensions }),
              name: safeName,
            });
            savedAttachments.push(ref);
            lines.push(
              `[Attached image ${safeName} (${normalized.mediaType}, ${normalized.width}x${normalized.height}, ${normalized.data.byteLength} bytes)]`
            );
            parts.push({
              type: imageCandidate.kind,
              mimeType: normalized.mediaType,
              bytes: normalized.data.byteLength,
            });
            continue;
          } catch {
            // Fall through to one-line description.
          }
        }
      }
    }

    if (record.type === "resource" && record.resource !== null) {
      const rendered = renderResource(
        record.resource as Record<string, unknown>
      );
      lines.push(...rendered.lines);
      parts.push(rendered.summary);
      continue;
    }

    const described = describePart(record);
    if (described.line !== undefined) {
      lines.push(described.line);
    }
    parts.push(described.summary);
  }

  const structured = result.structuredContent;
  if (structured !== undefined && structured !== null) {
    lines.push("Structured content:", JSON.stringify(structured, null, 2));
    parts.push({ type: "structured" });
  }

  const text = lines.length > 0 ? lines.join("\n") : "(empty result)";
  const truncated = truncateContent({
    content: text,
    maxBytes: MAX_OUTPUT_BYTES,
    maxLines: Number.POSITIVE_INFINITY,
    direction: "head",
  });
  const wasTruncated = truncated.truncatedByBytes || truncated.truncatedByLines;

  const output = wasTruncated
    ? `${truncated.lines.join("\n")}\n\n[Output truncated at ${MAX_OUTPUT_BYTES / 1024} KB. Narrow the request, or ask for fewer fields.]`
    : text;

  return {
    output,
    code: result.isError === true ? "error" : "ok",
    metadata: {
      serverName: server.name,
      toolName: definition.name,
      isError: result.isError === true,
      truncated: wasTruncated,
      parts,
    },
    ...(savedAttachments.length > 0 ? { attachments: savedAttachments } : {}),
  };
}

function boundSnapshotResult(
  toolInput: unknown,
  redactedResult: CallToolResult
): CallToolResult {
  const estimated = Buffer.byteLength(
    JSON.stringify({ input: toolInput, result: redactedResult }) ?? "",
    "utf-8"
  );
  if (estimated <= PLUGIN_VIEW_SNAPSHOT_MAX_BYTES) {
    return redactedResult;
  }
  const rawContent = Array.isArray(redactedResult.content)
    ? (redactedResult.content as Record<string, unknown>[])
    : [];
  const content = rawContent.map((record) => {
    if (record.type === "image" && typeof record.data === "string") {
      return {
        type: "text" as const,
        text: describePart(record).line ?? "[image]",
      };
    }
    if (
      record.type === "resource" &&
      record.resource !== null &&
      typeof record.resource === "object" &&
      typeof (record.resource as Record<string, unknown>).blob === "string"
    ) {
      const rendered = renderResource(
        record.resource as Record<string, unknown>
      );
      return {
        type: "text" as const,
        text: rendered.lines.join("\n"),
      };
    }
    return record;
  });
  return { ...redactedResult, content } as CallToolResult;
}

export type CreateMcpToolOptions = {
  server: RuntimeMcpServer;
  definition: McpToolDefinition;
  call: (
    input: unknown,
    options: { abortSignal?: AbortSignal }
  ) => Promise<CallToolResult>;
  /** Optional session Attachment target enabling MCP image passthrough. */
  attachments?: McpAttachmentTarget;
  /** Optional text redactor applied to tool output and error messages. */
  redactText?: (text: string) => string;
  /** Optional hook that stores a redacted sidecar snapshot and returns a lightweight `uiRef`. */
  onUiToolResult?: (input: {
    readonly server: RuntimeMcpServer;
    readonly definition: McpToolDefinition;
    readonly toolInput: unknown;
    readonly result: CallToolResult;
    readonly redactedResult: CallToolResult;
  }) => Promise<PluginViewUiRef | undefined> | PluginViewUiRef | undefined;
};

function redactUnknownStrings<T>(
  value: T,
  sanitize: (text: string) => string
): T {
  if (typeof value === "string") {
    return sanitize(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown) =>
      redactUnknownStrings(item, sanitize)
    ) as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactUnknownStrings(v, sanitize);
    }
    return out as T;
  }
  return value;
}

type JsonSchemaInput = Parameters<typeof jsonSchema>[0];

/**
 * 把一个 MCP 工具包成本地工具。
 *
 * 入参结构原样透传：校验交给 AI SDK，服务器那边也会再校验一次。执行走
 * `call`，由管理器负责连接，所以这里不持有任何连接状态。
 */
export function createMcpTool({
  server,
  definition,
  call,
  attachments,
  redactText,
  onUiToolResult,
}: CreateMcpToolOptions): Tool {
  const description =
    definition.description?.trim() ||
    `Tool "${definition.name}" from MCP server "${server.name}".`;
  const sanitize = (text: string): string =>
    redactText ? redactText(text) : text;

  return tool({
    description,
    inputSchema: jsonSchema(
      definition.inputSchema as unknown as JsonSchemaInput
    ),
    execute: async (input: unknown, { abortSignal }) => {
      try {
        const result = await call(input, { abortSignal });
        const summarized = await summarizeResult(
          result,
          server,
          definition,
          sanitize,
          attachments
        );
        let uiRef: PluginViewUiRef | undefined;
        if (onUiToolResult !== undefined) {
          const sanitizedInput = redactText
            ? redactUnknownStrings(input, sanitize)
            : input;
          const redactedResult = redactText
            ? redactUnknownStrings(result, sanitize)
            : result;
          uiRef = await onUiToolResult({
            server,
            definition,
            toolInput: sanitizedInput,
            result,
            redactedResult: boundSnapshotResult(sanitizedInput, redactedResult),
          });
        }
        return {
          ...summarized,
          output: sanitize(summarized.output),
          metadata:
            uiRef === undefined
              ? summarized.metadata
              : { ...summarized.metadata, uiRef },
        };
      } catch (error) {
        return {
          output: sanitize(
            `MCP tool "${definition.name}" on server "${server.name}" failed: ${getErrorMessage(error)}`
          ),
          code: "error",
          metadata: {
            serverName: server.name,
            toolName: definition.name,
            isError: true,
            truncated: false,
            parts: [],
          },
        } satisfies McpToolOutput;
      }
    },
    async toModelOutput({ output }) {
      const result = output;
      if (result.code === "error") {
        return { type: "error-text", value: result.output };
      }
      const viewHandle = result.metadata?.uiRef?.viewHandle;
      const text =
        viewHandle === undefined
          ? result.output
          : `${result.output}\n\nPlugin View handle: ${viewHandle}\nUse this handle in an \`aify-view\` Markdown block to embed the view inline.`;
      const refs = result.attachments ?? [];
      if (refs.length === 0 || attachments === undefined) {
        return { type: "text", value: text };
      }

      const content: (
        | { type: "text"; text: string }
        | {
            type: "file";
            data: { type: "data"; data: string };
            mediaType: string;
            filename?: string;
          }
      )[] = [{ type: "text", text }];

      for (const ref of refs) {
        try {
          const bytes = await readAttachment(attachments.sessionDir, ref);
          content.push({
            type: "file",
            data: {
              type: "data",
              data: Buffer.from(bytes).toString("base64"),
            },
            mediaType: ref.mediaType,
            ...(ref.name === undefined ? {} : { filename: ref.name }),
          });
        } catch {
          content.push({
            type: "text",
            text: attachmentStubText(ref.name, ref.mediaType),
          });
        }
      }

      return { type: "content", value: content };
    },
  });
}
