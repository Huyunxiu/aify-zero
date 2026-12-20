import { logger } from "@workspace/shared/logger";

import type {
  PreToolCallResult,
  ToolCallHookEvent,
  ToolStartDecision,
} from "../hooks-manager.js";
import { resolveToolStartDecision } from "../hooks-manager.js";

/** An approval function can abstain: null and undefined both mean no opinion. */
export type ToolApprovalDecision = ToolStartDecision | null | undefined;

/**
 * The approval answer for one Tool call.
 *
 * It receives the same call facts as `pre_tool_call`: the Tool name, the input
 * from the model, and the history. It returns `allow`, `ask`, `deny`, or abstains
 * (null / undefined). The function can be async. It folds with the `pre_tool_call`
 * decisions, and a refusal wins.
 */
export type ToolApprovalPattern = (
  request: ToolCallHookEvent
) => ToolApprovalDecision | Promise<ToolApprovalDecision>;

/**
 * Evaluate the approval decision for one call.
 *
 * It returns undefined when no function is registered. A function that throws
 * logs a warning and abstains: a bad rule cannot stop the Turn, and it cannot
 * silently pass the call.
 */
export async function evaluateToolApproval(
  pattern: ToolApprovalPattern | undefined,
  request: ToolCallHookEvent
): Promise<ToolStartDecision | undefined> {
  if (!pattern) {
    return undefined;
  }

  try {
    return (await pattern(request)) ?? undefined;
  } catch (error) {
    logger.warn("[tool-approval] pattern failed", error);
    return undefined;
  }
}

/**
 * Folds the hooks' answers and the agent's own answer into the call's decision.
 *
 * One veto survives everything else: a refusal. A refusal from either side is
 * the answer, and no later allow talks it out of it. Otherwise the agent's
 * answer leads: when it says allow, the `ask` a hook raised closes with it;
 * when it says ask, the call still waits for the user. An agent that abstains
 * leaves the hooks' answer in place.
 */
export function resolveCallDecision(
  hookDecisions: readonly PreToolCallResult[],
  decision?: ToolStartDecision
): ToolStartDecision | undefined {
  const hooks = resolveToolStartDecision(hookDecisions);

  if (decision?.decision === "deny") {
    return decision;
  }

  if (hooks?.decision === "deny") {
    return hooks;
  }

  return decision ?? hooks;
}
