import type { ApprovalPolicy } from "@workspace/agent-client";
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

export interface ResolveCallDecisionOptions {
  /** Active Approval Policy of the session; only `unrestricted` lowers a hook `ask`. */
  readonly policy?: ApprovalPolicy;
}

/**
 * Folds hook decisions and the session approval decision on a monotonic
 * narrowing lattice (`allow` < `ask` < `deny`).
 *
 * A `deny` from either side always stands, including under `unrestricted`.
 * A hook `ask` escalates `allow` (Fast Path, Allow Rule, or Approval Judge)
 * unless the session policy is `unrestricted`. Allow Rule suggestions come
 * only from the session policy's own `ask`, never from a hook-only escalation.
 */
export function resolveCallDecision(
  hookDecisions: readonly PreToolCallResult[],
  decision?: ToolStartDecision,
  options?: ResolveCallDecisionOptions
): ToolStartDecision | undefined {
  const hooks = resolveToolStartDecision(hookDecisions);

  if (decision?.decision === "deny") {
    return decision;
  }

  if (hooks?.decision === "deny") {
    return hooks;
  }

  if (hooks?.decision === "ask") {
    if (options?.policy === "unrestricted") {
      return decision ?? { decision: "allow" };
    }
    if (decision?.decision === "ask") {
      const reason = hooks.reason ?? decision.reason;
      const descriptor = decision.descriptor ?? hooks.descriptor;
      return {
        decision: "ask",
        ...(reason === undefined ? {} : { reason }),
        ...(descriptor === undefined ? {} : { descriptor }),
      };
    }
    return hooks;
  }

  return decision ?? hooks;
}
