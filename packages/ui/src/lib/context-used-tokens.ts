import { contextFootprintOf } from "@workspace/agent-client";
import type { AgentToolSet, AgentTurn } from "@workspace/agent-client";

/**
 * One fact that states how full the window is, and when it was true.
 *
 * `rank` breaks a tie: a compaction states the footprint of the prompt it made,
 * so it beats a model answer stamped with the same moment.
 */
type Footprint = {
  at: number;
  tokens: number;
  rank: number;
};

const RANK_ANSWER = 0;
const RANK_COMPACTION = 1;

/** Keep the newer footprint, and the stronger one when the times are equal. */
function newer(
  current: Footprint | undefined,
  candidate: Footprint
): Footprint {
  if (current === undefined) {
    return candidate;
  }
  if (candidate.at > current.at) {
    return candidate;
  }
  if (candidate.at === current.at && candidate.rank > current.rank) {
    return candidate;
  }

  return current;
}

/**
 * The token count that the context ring shows for the next prompt.
 *
 * A settled assistant turn's header is the authority: it stated the footprint
 * when the turn ended, and a reader may hold only the steps the first screen
 * needs. A turn without a header — one that still runs, one saved before the
 * header held a footprint, or a compaction — is reduced from the steps it
 * holds. The newest fact across the branch wins.
 * @param turns - the loaded branch, oldest first.
 * @returns the footprint of the next prompt, or 0 when nothing reports one.
 */
export function contextUsedTokens(
  turns: readonly AgentTurn<AgentToolSet>[]
): number {
  let footprint: Footprint | undefined;

  for (const turn of turns) {
    if (turn.type === "user") {
      continue;
    }

    const settled = turn.status !== "streaming";
    const stored =
      turn.type === "assistant" && settled ? turn.contextTokens : undefined;
    const computed =
      stored === undefined ? contextFootprintOf(turn) : undefined;
    const tokens = stored ?? computed?.tokens;

    // A zero count says nothing about the prompt: it is not a footprint.
    if (tokens === undefined || tokens <= 0) {
      continue;
    }

    footprint = newer(footprint, {
      at:
        stored === undefined
          ? (computed?.at ?? turn.createdAt)
          : (turn.completedAt ?? turn.createdAt),
      rank: turn.type === "compaction" ? RANK_COMPACTION : RANK_ANSWER,
      tokens,
    });
  }

  return footprint?.tokens ?? 0;
}
