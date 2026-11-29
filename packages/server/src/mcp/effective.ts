import type { McpServerConfig } from "@workspace/agent";
import {
  botMcpConfigSchema,
  DEFAULT_BOT_MCP_CONFIG,
} from "@workspace/agent-client";
import type { BotMcpConfig } from "@workspace/agent-client";

/** The Bot facts that resolving a Bot-private stdio server needs. */
export interface BotStdioContext {
  readonly env: Record<string, string>;
  readonly workspaceDir: string;
}

/** Parse stored JSON into a valid Bot MCP configuration with canonical defaults. */
export function parseBotMcpConfig(raw: unknown): BotMcpConfig {
  const parsed = botMcpConfigSchema.safeParse(raw);
  return parsed.success ? parsed.data : { ...DEFAULT_BOT_MCP_CONFIG };
}

/** Return the global MCP servers inherited by a Bot under its `globalMode` rule. */
export function selectInheritedGlobalMcpServers(
  botMcp: Pick<BotMcpConfig, "globalMode" | "globalServerIds">,
  globalServers: readonly McpServerConfig[]
): McpServerConfig[] {
  return botMcp.globalMode === "all"
    ? [...globalServers]
    : globalServers.filter((server) =>
        botMcp.globalServerIds.includes(server.id)
      );
}

/**
 * Resolve one Bot-private stdio MCP server with the Bot workspace cwd and
 * merged Bot environment variables (server-specific env takes precedence).
 */
export function resolveBotStdioServer(
  server: McpServerConfig,
  context: BotStdioContext
): McpServerConfig {
  if (server.transport.type !== "stdio") {
    return server;
  }

  return {
    ...server,
    transport: {
      ...server.transport,
      cwd: server.transport.cwd ?? context.workspaceDir,
      env: { ...context.env, ...server.transport.env },
    },
  };
}

/** Resolve a Bot's private MCP servers, without the inherited global ones. */
export function resolveBotPrivateServers(
  botMcp: Pick<BotMcpConfig, "servers">,
  context: BotStdioContext
): McpServerConfig[] {
  return botMcp.servers.map((server) => resolveBotStdioServer(server, context));
}

/** Compute the effective MCP server list for a Bot (inherited globals + resolved private servers). */
export function resolveEffectiveMcpServers(
  botMcp: Pick<BotMcpConfig, "globalMode" | "globalServerIds" | "servers">,
  context: BotStdioContext,
  globalServers: readonly McpServerConfig[]
): McpServerConfig[] {
  return [
    ...selectInheritedGlobalMcpServers(botMcp, globalServers),
    ...resolveBotPrivateServers(botMcp, context),
  ];
}
