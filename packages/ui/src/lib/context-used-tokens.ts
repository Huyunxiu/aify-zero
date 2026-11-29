import type { AgentToolSet, AgentTurn } from "@workspace/agent-client";

/**
 * The token count that the context ring shows for the latest prompt.
 *
 * A compaction record describes the prompt that replaced the history, so it
 * wins over the last assistant usage unless a later assistant step reports a
 * newer count. A zero-token usage is not a count: it says nothing about the
 * prompt.
 */
export function contextUsedTokens(
  turns: readonly AgentTurn<AgentToolSet>[]
): number {
  let usage: { at: number; tokens: number } | undefined;
  let latestCompaction: { at: number; tokens: number } | undefined;

  for (const turn of turns) {
    for (const step of turn.content) {
      if (step.type === "compaction") {
        const record = step.content.find(
          (part) => part.type === "compaction"
        )?.record;
        if (
          record &&
          (!latestCompaction || record.createdAt >= latestCompaction.at)
        ) {
          latestCompaction = {
            at: record.createdAt,
            tokens: record.tokensAfter,
          };
        }
      } else if (step.type === "assistant" && step.usage) {
        const tokens = step.usage.totalTokens ?? 0;
        if (tokens > 0 && (!usage || step.createdAt >= usage.at)) {
          usage = { at: step.createdAt, tokens };
        }
      }
    }
  }

  return latestCompaction && (!usage || latestCompaction.at >= usage.at)
    ? latestCompaction.tokens
    : (usage?.tokens ?? 0);
}
