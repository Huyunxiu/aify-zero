import type {
  ApprovalAdapter,
  ApprovalClass,
  ToolApprovalDecision,
} from "../approval";
import { classifyAnnotations } from "../approval";
import type { ToolCallHookEvent } from "../hooks-manager";
import { splitMcpToolName } from "./config";
import type { McpManager } from "./manager";

/**
 * One Tool name lookup: is it our MCP Tool, and if so, the result can still be absent.
 */
type McpToolLookup =
  | { owned: false }
  | { owned: true; resolved: ReturnType<McpManager["resolveTool"]> };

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
  serverIds?: ReadonlySet<string>
): McpToolLookup {
  const parsed = splitMcpToolName(toolName);
  if (!parsed || !manager.hasServer(parsed.serverName, serverIds)) {
    return { owned: false };
  }

  return { owned: true, resolved: manager.resolveTool(toolName, serverIds) };
}

/**
 * The MCP adapter for the approval seam.
 *
 * It hides the manager and its server scope behind one interface: the class of an
 * MCP Tool, the server name an Allow Rule matches, and the answer for an MCP call.
 * It is mounted by the composition root, not as a `pre_tool_call` hook: a sub
 * session inherits the composed approval function but not extension hooks, so a
 * hook would let an MCP call in a sub session skip the question.
 *
 * An annotation is the server's own claim, so treat it as untrusted: only an
 * explicit "read only" is a read, an explicit "destructive" is a mutation, and the
 * rest is unknown. The adapter asks for a destructive Tool without an opt-in ask
 * from the policy, allows an unannotated Tool only when the server opts in, and
 * asks when the server is known but the Tool table has no entry (a Tool from an
 * older Turn, a replaced generation).
 */
export function createMcpApprovalAdapter(
  manager: McpManager,
  serverIds?: ReadonlySet<string>
): Required<ApprovalAdapter> {
  const classifyTool = (toolName: string): ApprovalClass | undefined => {
    const lookup = lookupMcpTool(manager, toolName, serverIds);
    if (!lookup.owned) {
      return undefined;
    }

    // The prefix is ours but the Tool table has no entry: we do not know what it does, so treat it as unknown.
    return lookup.resolved
      ? classifyAnnotations(lookup.resolved.definition.annotations)
      : "unknown";
  };

  const serverName = (toolName: string): string | undefined => {
    const parsed = splitMcpToolName(toolName);
    if (!parsed || !manager.hasServer(parsed.serverName, serverIds)) {
      return undefined;
    }
    return parsed.serverName;
  };

  const decide = (request: ToolCallHookEvent): ToolApprovalDecision => {
    const lookup = lookupMcpTool(manager, request.toolName, serverIds);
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

  return { classifyTool, serverName, decide };
}
