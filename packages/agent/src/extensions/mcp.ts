import { attachmentOwner } from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import { logger } from "@workspace/shared/logger";

import { mcpExposureType, mcpToolName } from "../mcp/config";
import type { McpLease, McpManager } from "../mcp/manager";
import type { RuntimeMcpServer } from "../mcp/runtime";
import { createMcpTool } from "../mcp/tool";
import type { CreateMcpToolOptions } from "../mcp/tool";
import type { CatalogUnavailable } from "./capabilities";
import { Capabilities } from "./capabilities";
import type { ExtensionAPI, ExtensionOptions } from "./types";
import { Extension } from "./types";

export interface McpExtensionOptions extends ExtensionOptions {
  /** Process-level connection manager owned by the host. */
  manager: McpManager;
  servers: readonly RuntimeMcpServer[];
  /** Optional text redactor applied to MCP tool output and error messages. */
  redactText?: (text: string) => string;
  /** Optional hook capturing Plugin View sidecar snapshots and returning lightweight `uiRef`s. */
  onUiToolResult?: CreateMcpToolOptions["onUiToolResult"];
}

/**
 * The MCP extension.
 *
 * At assembly, it borrows a snapshot of the tools from the manager and registers
 * each tool as a local tool with the prefix `serverName__toolName`. It skips a
 * server it cannot reach and continues assembly. At session end it returns only
 * the leases; the manager closes idle connections.
 *
 * Approval does not live here: see `createMcpApprovalAdapter`.
 */
export class McpExtension extends Extension {
  readonly #manager: McpManager;
  readonly #servers: readonly RuntimeMcpServer[];
  readonly #redactText?: (text: string) => string;
  readonly #onUiToolResult?: CreateMcpToolOptions["onUiToolResult"];
  #leases: McpLease[] = [];
  /** 这次装配没就绪的服务器，给工具目录的搜索结果用。 */
  #unavailable: CatalogUnavailable[] = [];

  constructor(options: McpExtensionOptions) {
    super(options);
    this.#manager = options.manager;
    this.#servers = options.servers;
    this.#redactText = options.redactText;
    this.#onUiToolResult = options.onUiToolResult;
  }

  async init(api: ExtensionAPI): Promise<void> {
    // 同一个实例被重复装配时，先还掉上一轮的引用，否则引用计数回不到 0。
    this.dispose();

    this.#unavailable = [];

    const enabled = this.#servers.filter((server) => server.enabled);
    // Acquire enabled MCP servers concurrently so cold starts do not stack
    // serially, while preserving declaration order when registering tools.
    const acquired = await Promise.all(
      enabled.map(async (server) => ({
        server,
        lease: await this.#manager.acquire(server),
      }))
    );

    for (const { server, lease } of acquired) {
      this.#leases.push(lease);

      if (lease.status !== "ready") {
        let reason = "failed to start";
        if (lease.status === "needs-auth") {
          reason = "needs authorization";
        } else if (lease.status === "circuit-open") {
          reason = "circuit breaker open";
        } else if (lease.status === "degraded") {
          reason = "temporarily unavailable";
        }
        this.#unavailable.push({
          server: server.name,
          reason,
        });
        continue;
      }

      const sessionDir = api.environment?.sessionDir;
      const attachmentTarget =
        typeof sessionDir === "string" && sessionDir.length > 0
          ? {
              sessionDir,
              owner: attachmentOwner(
                api.environment.blobOwnerSessionId ?? api.environment.sessionId
              ),
            }
          : undefined;

      for (const definition of lease.tools) {
        const name = mcpToolName(server.name, definition.name);
        try {
          api.tool(
            name,
            createMcpTool({
              server,
              definition,
              call: (input, options) =>
                lease.callTool(definition.name, input, options),
              ...(attachmentTarget === undefined
                ? {}
                : { attachments: attachmentTarget }),
              ...(this.#redactText === undefined
                ? {}
                : { redactText: this.#redactText }),
              ...(this.#onUiToolResult === undefined
                ? {}
                : { onUiToolResult: this.#onUiToolResult }),
            }),
            {
              exposure: mcpExposureType(server),
              dynamic: true,
              pluginId: `mcp:${server.name}`,
            }
          );
        } catch (error) {
          // 一个服务器里的坏工具不该让整个会话装配失败。
          logger.warn(
            `[mcp] tool "${name}" was not registered: ${getErrorMessage(error)}`
          );
        }
      }
    }

    // 工具目录问的是「哪些服务器的工具不在里面」；只有这里知道答案。
    api.provide(Capabilities.catalogUnavailable, () => this.#unavailable);
  }

  dispose(): void {
    for (const lease of this.#leases) {
      lease.release();
    }
    this.#leases = [];
    this.#unavailable = [];
  }
}
