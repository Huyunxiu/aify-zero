import { keepPreviousData } from "@tanstack/react-query";
import type { ContextBreakdown } from "@workspace/agent-client";

/**
 * The TanStack Query key of one session's Context Breakdown.
 *
 * The occupancy and the revision are in the key, so a settled turn asks again.
 */
export const contextBreakdownQueryKey = (
  sessionId: string | undefined,
  usedTokens: number,
  revisionKey: string
) => ["contextBreakdown", sessionId ?? "", usedTokens, revisionKey] as const;

/**
 * The query of the Context Breakdown Popover body.
 *
 * A settled turn changes the revision key, which refetches and keeps the old
 * reading on screen until the new one lands.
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
