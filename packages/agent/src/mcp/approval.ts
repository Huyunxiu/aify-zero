import type {
  ApprovalAdapter,
  ApprovalClass,
  ApprovalServerInfo,
  ToolApprovalDecision,
} from "../approval";
import { classifyAnnotations } from "../approval";
import type { ToolCallHookEvent } from "../hooks-manager";
import { splitMcpToolName } from "./config";
import type { McpManager, McpServerScope } from "./manager";
import { mcpPoolKey, resolveMcpRuntimeMeta } from "./runtime";
import type { RuntimeMcpServer } from "./runtime";

/**
 * One Tool name lookup: is it our MCP Tool, and if so, the result can still be absent.
 */
type McpToolLookup =
  | { owned: false }
  | { owned: true; resolved: ReturnType<McpManager["resolveTool"]> };

function isRuntimeServerList(
  scope: ReadonlySet<string> | readonly RuntimeMcpServer[]
): scope is readonly RuntimeMcpServer[] {
  return Array.isArray(scope);
}

function toManagerScope(
  scope?: ReadonlySet<string> | readonly RuntimeMcpServer[]
): {
  readonly managerScope?: McpServerScope;
  readonly serversByName?: ReadonlyMap<string, RuntimeMcpServer>;
} {
  if (scope === undefined) {
    return {};
  }
  if (!isRuntimeServerList(scope)) {
    return { managerScope: scope };
  }
  const poolKeys = new Set<string>();
  const serversByName = new Map<string, RuntimeMcpServer>();
  for (const server of scope) {
    poolKeys.add(mcpPoolKey(server));
    serversByName.set(server.name, server);
  }
  return {
    managerScope: { poolKeys },
    serversByName,
  };
}

/**
 * First decide whether the server is one that we configured, then resolve.
 *
 * Both class lookup and answering need these two steps, so the check stays here.
 * When the prefix is ours but the server is not configured, `resolveTool` also
 * returns empty, but the meaning differs: the first is not an MCP Tool, the second
 * is a stale Tool.
 */
function lookupMcpTool(
  manager: McpManager,
  toolName: string,
  managerScope?: McpServerScope
): McpToolLookup {
  const parsed = splitMcpToolName(toolName);
  if (!parsed || !manager.hasServer(parsed.serverName, managerScope)) {
    return { owned: false };
  }

  return {
    owned: true,
    resolved: manager.resolveTool(toolName, managerScope),
  };
}

/**
 * The MCP adapter for the approval seam.
 *
 * It hides the manager and its server scope behind one interface: the class of an
 * MCP Tool, the server name/identity/origin/transportDigest an Allow Rule matches,
 * and the answer for an MCP call. It is mounted by the composition root, not as a
 * `pre_tool_call` hook: a sub session inherits the composed approval function but
 * not extension hooks, so a hook would let an MCP call in a sub session skip the
 * question.
 */
export function createMcpApprovalAdapter(
  manager: McpManager,
  scope?: ReadonlySet<string> | readonly RuntimeMcpServer[]
): Required<ApprovalAdapter> {
  const { managerScope, serversByName } = toManagerScope(scope);

  const resolveOwningServer = (
    toolName: string
  ): RuntimeMcpServer | undefined => {
    const parsed = splitMcpToolName(toolName);
    if (!parsed) {
      return undefined;
    }
    const direct = serversByName?.get(parsed.serverName);
    if (direct !== undefined) {
      return direct;
    }
    return manager.findServerByName(parsed.serverName, managerScope);
  };

  const classifyTool = (toolName: string): ApprovalClass | undefined => {
    const lookup = lookupMcpTool(manager, toolName, managerScope);
    if (!lookup.owned) {
      return undefined;
    }

    // The prefix is ours but the Tool table has no entry: we do not know what it does, so treat it as unknown.
    return lookup.resolved
      ? classifyAnnotations(lookup.resolved.definition.annotations)
      : "unknown";
  };

  const serverInfo = (toolName: string): ApprovalServerInfo | undefined => {
    const server = resolveOwningServer(toolName);
    if (server === undefined) {
      return undefined;
    }
    const meta = resolveMcpRuntimeMeta(server);
    return {
      name: server.name,
      identity: meta.serverIdentity,
      origin: meta.origin,
      transportDigest: meta.transportDigest,
    };
  };

  const decide = (request: ToolCallHookEvent): ToolApprovalDecision => {
    const lookup = lookupMcpTool(manager, request.toolName, managerScope);
    if (!lookup.owned) {
      // Not our Tool name shape: let the later rules answer.
      return undefined;
    }

    if (!lookup.resolved) {
      return { decision: "ask" };
    }

    const { server, definition } = lookup.resolved;
    const toolClass = classifyAnnotations(definition.annotations);

    if (toolClass === "mutate") {
      return { decision: "ask" };
    }

    if (toolClass === "read") {
      return { decision: "allow" };
    }

    return server.autoApprove ? { decision: "allow" } : { decision: "ask" };
  };

  return {
    classifyTool,
    serverInfo,
    decide,
  };
}
