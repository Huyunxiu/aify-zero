import { keepPreviousData } from "@tanstack/react-query";
import type { ContextBreakdown } from "@workspace/agent-client";

/**
 * The TanStack Query key of one session's Context Breakdown.
 *
 * The used tokens and the revision key are part of the key, so a settled turn
 * or a compaction asks again. The session id keeps two sessions apart.
 * @param sessionId - the session whose breakdown is read.
 * @param usedTokens - the Context Occupancy the breakdown describes.
 * @param revisionKey - the identity of the newest turn.
 * @returns the key.
 */
export const contextBreakdownQueryKey = (
  sessionId: string | undefined,
  usedTokens: number,
  revisionKey: string
) => ["contextBreakdown", sessionId ?? "", usedTokens, revisionKey] as const;

/**
 * The query of the Context Breakdown Popover body.
 *
 * The body mounts only while the Popover is open, so the request runs when the
 * reader asks for it. A settled turn changes the revision key, which refetches
 * at that seam and keeps the old reading on screen until the new one lands.
 * @param input.fetch - the request of the endpoint.
 * @param input.sessionId - the session, or undefined before one is open.
 * @param input.usedTokens - the Context Occupancy in force.
 * @param input.revisionKey - the identity of the newest turn.
 * @returns the options of the query.
 */
export const contextBreakdownQueryOptions = (input: {
  fetch: () => Promise<{ breakdown: ContextBreakdown | null }>;
  sessionId: string | undefined;
  usedTokens: number;
  revisionKey: string;
}) => ({
  enabled: input.sessionId !== undefined && input.usedTokens > 0,
  placeholderData: keepPreviousData,
  queryFn: input.fetch,
  queryKey: contextBreakdownQueryKey(
    input.sessionId,
    input.usedTokens,
    input.revisionKey
  ),
});
