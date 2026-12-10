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

/**
 * Tools that coordinate a session rather than change the workspace.
 *
 * They run without a prompt under `edit` and `auto`: they do not lift the
 * sandbox, and every call they start is governed by the same policy. `job-kill`
 * and `stop-agent` stop work; the rest list, create, or steer it.
 */
const SESSION_COORDINATION_TOOLS = new Set([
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
 * Passes reads, Memory Tools, session coordination tools, `readOnlyHint` MCP
 * tools, and workspace-contained `write-file`/`edit-file` calls excluding `.git`
 * and external sibling worktrees.
 *
 * The answer is always a Promise: a caller that forgets `await` reads an object,
 * never a truthy value that would pass a call the check never finished.
 */
export async function isStaticFastPath(
  request: ToolCallHookEvent,
  toolClass: ApprovalClass,
  context: {
    projectDirs: readonly string[];
    sandbox: Sandbox;
  }
): Promise<boolean> {
  if (toolClass === "read") {
    return true;
  }

  if (
    MEMORY_TOOLS.has(request.toolName) ||
    SESSION_COORDINATION_TOOLS.has(request.toolName)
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
    return await isWorkspaceSafeEditPath(
      pathValue,
      context.projectDirs,
      context.sandbox
    );
  }

  return false;
}
