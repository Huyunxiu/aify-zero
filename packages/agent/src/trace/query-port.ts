import type {
  TraceOverview,
  TraceQueryInput,
  TraceQueryPage,
  TraceRecentSessionEntry,
  TraceSpanDetail,
} from "@workspace/agent-client";

/**
 * Read-only Trace query surface provided by the host to AI self-analysis tools.
 *
 * The agent package never opens SQLite directly; the server supplies an
 * implementation backed by `trace_span`, `LiveSpanRegistry`, and lazy event log reads.
 */
export interface TraceQueryPort {
  getOverview(input: {
    sessionId: string;
    includeSubagents?: boolean;
  }): Promise<TraceOverview | null>;

  querySpans(input: TraceQueryInput): Promise<TraceQueryPage | null>;

  getSpanDetail(input: {
    sessionId: string;
    spanId: string;
    includeRequestBodies?: boolean;
    maxChars?: number;
  }): Promise<TraceSpanDetail | null>;

  listRecentSessions(input?: {
    limit?: number;
  }): Promise<TraceRecentSessionEntry[]>;
}
