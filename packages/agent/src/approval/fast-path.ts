import type { Sandbox } from "@workspace/sandbox";

import type { ToolCallHookEvent } from "../hooks-manager.js";
import { isWorkspaceSafeEditPath } from "./allow-rules.js";
import type { ApprovalClass } from "./classes.js";
import { builtinToolRule } from "./classes.js";

/**
 * Deterministic fast path shared by `edit` and `auto` Approval Policies.
 *
 * Passes reads, the Fast Path Tools in the built-in rule table (Memory Tools
 * and session coordination tools), `readOnlyHint` MCP tools, and
 * workspace-contained `write-file`/`edit-file` calls excluding `.git` and
 * external sibling worktrees.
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

  const fastPath = builtinToolRule(request.toolName)?.fastPath;
  if (fastPath === true) {
    return true;
  }

  if (fastPath !== "workspace-edit") {
    return false;
  }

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
