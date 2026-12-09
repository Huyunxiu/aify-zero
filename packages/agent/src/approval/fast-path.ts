import type { Sandbox } from "@workspace/sandbox";

import type { ApprovalClass } from "../approval-classes.js";
import type { ToolCallHookEvent } from "../hooks-manager.js";
import { isWorkspaceSafeEditPath } from "./allow-rules.js";

const MEMORY_TOOLS = new Set([
  "memory-list",
  "memory-read",
  "memory-write",
  "memory-edit",
  "memory-delete",
  "search-transcripts",
  "read-transcript",
]);

const READONLY_SESSION_HELPERS = new Set([
  "list-agents",
  "create-subagent",
  "send-message",
  "stop-agent",
  "job-list",
  "job-output",
  "job-kill",
  "timer-list",
  "timer-set",
  "timer-cancel",
  "automation-list",
]);

/**
 * Deterministic fast path shared by `edit` and `auto` Approval Policies.
 *
 * Passes reads, Memory Tools, session coordination helpers, `readOnlyHint` MCP
 * tools, and workspace-contained `write-file`/`edit-file` calls excluding `.git`
 * and external sibling worktrees.
 */
export function isStaticFastPath(
  request: ToolCallHookEvent,
  toolClass: ApprovalClass,
  context: {
    projectDirs: readonly string[];
    sandbox: Sandbox;
  }
): boolean | Promise<boolean> {
  if (toolClass === "read") {
    return true;
  }

  if (
    MEMORY_TOOLS.has(request.toolName) ||
    READONLY_SESSION_HELPERS.has(request.toolName)
  ) {
    return true;
  }

  if (request.toolName === "write-file" || request.toolName === "edit-file") {
    const pathValue =
      request.input &&
      typeof request.input === "object" &&
      typeof (request.input as { path?: unknown }).path === "string"
        ? (request.input as { path: string }).path
        : undefined;
    if (!pathValue) {
      return false;
    }
    return isWorkspaceSafeEditPath(
      pathValue,
      context.projectDirs,
      context.sandbox
    );
  }

  return false;
}
