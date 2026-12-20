import type { ApprovalPolicy } from "@workspace/agent-client";

import { refusedClassNouns } from "./policy.js";

/**
 * The notice a session adds to its prompt, or nothing when it refuses nothing.
 *
 * Two sentences: what will be refused, and what to do about it. It says "will be
 * refused" rather than "you may not": the sandbox decides what is possible, and the
 * policy only decides who gets asked.
 *
 * A subagent reads the same notice, but it has no questionnaire to keep: the
 * parent takes that tool away. `subagent` drops the clause that would promise it.
 */
export function renderApprovalNotice(
  policy: ApprovalPolicy,
  options: { subagent?: boolean } = {}
): string | undefined {
  const refused = refusedClassNouns(policy);
  if (refused.length === 0) {
    return undefined;
  }

  const list =
    refused.length === 1
      ? refused[0]
      : `${refused.slice(0, -1).join(", ")} and ${refused.at(-1)}`;

  const stillWorks = options.subagent
    ? "Reads and searches still work."
    : "Reads, searches, and the questionnaire still work.";

  return [
    "## Approval",
    "",
    `This session refuses ${list} before the call runs. ${stillWorks}`,
    "When a call is refused, tell the user what stopped it. Do not run the same call through another tool.",
  ].join("\n");
}
