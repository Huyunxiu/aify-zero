import type { ApprovalPolicy } from "@workspace/agent-client";

import type { ToolStartDecision } from "../hooks-manager.js";
import type { ApprovalClass } from "./classes.js";

/**
 * What a policy calls a class when it refuses one, in the words the model reads.
 *
 * One list feeds two readers: the refusal sentence the model receives, and the
 * notice the prompt carries. A class that has no noun is left out of both, so a
 * policy that refuses it still says nothing about it — keep this list complete.
 */
const CLASS_NOUN: Readonly<Partial<Record<ApprovalClass, string>>> = {
  mutate: "writes to disk",
  exec: "shell commands",
};

/** What the read-only policy says when it refuses a class. The model reads it alone. */
const POLICY_REFUSAL: Readonly<Partial<Record<ApprovalClass, string>>> = {
  mutate: `This session's approval policy refuses ${CLASS_NOUN.mutate}.`,
  exec: `This session's approval policy refuses ${CLASS_NOUN.exec}.`,
};

/**
 * What a policy refuses before any other rule reads the call.
 *
 * Only `readonly` refuses classes today. `edit` asks outside the Fast Path,
 * `auto` sends the call to the Approval Judge, and `unrestricted` allows; those
 * postures live in the decision order instead of a static answer table.
 * `interact` is not here either: a questionnaire asks under every policy, and
 * the decision order applies that rule before the host rules.
 */
const REFUSALS: Readonly<
  Partial<
    Record<
      ApprovalPolicy,
      Readonly<Partial<Record<ApprovalClass, ToolStartDecision>>>
    >
  >
> = {
  readonly: {
    mutate: { decision: "deny", reason: POLICY_REFUSAL.mutate },
    exec: { decision: "deny", reason: POLICY_REFUSAL.exec },
  },
};

/** The refusal a policy gives for one class, or `undefined` when it refuses nothing there. */
export function policyRefusal(
  policy: ApprovalPolicy,
  toolClass: ApprovalClass
): ToolStartDecision | undefined {
  return REFUSALS[policy]?.[toolClass];
}

/** The classes the policy refuses, in the words the model reads. */
export function refusedClassNouns(policy: ApprovalPolicy): string[] {
  const refused: string[] = [];
  for (const [toolClass, noun] of Object.entries(CLASS_NOUN)) {
    if (
      noun &&
      policyRefusal(policy, toolClass as ApprovalClass)?.decision === "deny"
    ) {
      refused.push(noun);
    }
  }
  return refused;
}

/**
 * How strict each Approval Policy is, from the strictest.
 *
 * Only the order matters: a run that takes the stricter of two policies can
 * never let more pass than either of them allows.
 */
const APPROVAL_STRICTNESS: Readonly<Record<ApprovalPolicy, number>> = {
  readonly: 0,
  edit: 1,
  auto: 2,
  unrestricted: 3,
};

/**
 * The stricter of two Approval Policies.
 *
 * A Delegated Bot takes this answer, so starting another Bot can never loosen
 * the approval stance of the session that started it.
 */
export function strictestApprovalPolicy(
  left: ApprovalPolicy,
  right: ApprovalPolicy
): ApprovalPolicy {
  return APPROVAL_STRICTNESS[left] <= APPROVAL_STRICTNESS[right] ? left : right;
}
