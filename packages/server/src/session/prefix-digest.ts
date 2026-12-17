import { createHash } from "node:crypto";

import type { ApprovalPolicy, BotToolGroups } from "@workspace/agent-client";
import type { ModelEffort } from "@workspace/shared/constants";
import type { ModelRef } from "@workspace/shared/model";

/** Host inputs that precede the Memory section in the System Prompt. */
export interface PromptPrefixDigestInput {
  readonly model: ModelRef;
  readonly effort?: ModelEffort;
  readonly botId: string;
  readonly instructions: string;
  readonly timeZone: string | null;
  readonly approvalPolicy: ApprovalPolicy;
  readonly projectDirs: readonly string[];
  readonly mcpServers: readonly string[];
  readonly toolGroups: BotToolGroups;
}

/** Hash the host-owned prompt inputs shared by main and delegated runs. */
export function buildPromptPrefixDigest(
  input: PromptPrefixDigestInput
): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        model: input.model,
        effort: input.effort ?? null,
        botId: input.botId,
        instructions: input.instructions,
        timeZone: input.timeZone,
        approvalPolicy: input.approvalPolicy,
        projectDirs: input.projectDirs,
        mcpServers: input.mcpServers,
        toolGroups: input.toolGroups,
      })
    )
    .digest("hex");
}
