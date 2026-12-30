import {
  ACTION_CATEGORIES,
  TRACE_SPAN_SORT_BY,
  TRACE_SPAN_STATUSES,
} from "@workspace/agent-client";
import type {
  TraceInspectToolOutput,
  TraceOverviewToolOutput,
  TraceQueryToolOutput,
} from "@workspace/agent-client";
import { tool } from "ai";
import { z } from "zod";

import type { TraceQueryPort } from "../trace/query-port";

const MAX_TOOL_QUERY_LIMIT = 50;
const DEFAULT_TOOL_QUERY_LIMIT = 20;
const MAX_TOOL_QUERY_RESPONSE_BYTES = 8 * 1024;
const DEFAULT_INSPECT_MAX_CHARS = 4000;
const MAX_INSPECT_MAX_CHARS = 12_000;
const MIN_INSPECT_MAX_CHARS = 200;

export interface TraceToolsOptions {
  readonly query: TraceQueryPort;
  readonly currentSessionId: string;
}

/**
 * Create the three read-only AI self-analysis tools:
 * `trace-overview`, `trace-query`, and `trace-inspect`.
 */
export function createTraceTools(options: TraceToolsOptions) {
  const traceOverview = tool({
    description: [
      "Get a compact performance and token overview of one session Trace.",
      "Defaults to the current session when sessionId is omitted.",
      'Pass sessionId: "list-recent" to list recent sessions with their span counts, duration, tokens, and errors.',
      "Returns Self vs Total ledgers (active time vs human approval wait time), cache hit rate, TTFT, sidecar spend, subagent summaries, slowest tools, largest outputs, expensive turns, recent errors, active spans, and context breakdown.",
    ].join("\n"),
    inputSchema: z.object({
      sessionId: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Target session id. Omit for the current session, or pass "list-recent" to discover recent sessions.'
        ),
      includeSubagents: z
        .boolean()
        .optional()
        .describe(
          "Include child subagent spans in the Total ledger and highlights. Defaults to true."
        ),
    }),
    execute: async ({
      sessionId,
      includeSubagents,
    }): Promise<TraceOverviewToolOutput> => {
      if (sessionId === "list-recent") {
        const recentSessions = await options.query.listRecentSessions({
          limit: 20,
        });
        return {
          code: "ok",
          output: { recentSessions },
        };
      }

      const targetSessionId = sessionId ?? options.currentSessionId;
      const overview = await options.query.getOverview({
        sessionId: targetSessionId,
        includeSubagents: includeSubagents ?? true,
      });
      if (overview === null) {
        return {
          code: "error",
          output: { recentSessions: [] },
          message: `Session "${targetSessionId}" was not found or has been deleted.`,
        };
      }

      return {
        code: "ok",
        output: overview,
      };
    },
  });

  const traceQuery = tool({
    description: [
      "Filter and sort Trace Spans for one session without loading raw tool or prompt payloads.",
      "Use this after trace-overview to drill into slow tools, retries, errors, large outputs, sidecars, jobs, or specific turns.",
      "Limit is capped at 50 spans per page to protect context budget.",
    ].join("\n"),
    inputSchema: z.object({
      sessionId: z
        .string()
        .min(1)
        .optional()
        .describe("Target session id. Defaults to the current session."),
      turnId: z.string().min(1).optional().describe("Restrict to one turn id."),
      includeSubagents: z
        .boolean()
        .optional()
        .describe("Include child subagent spans. Defaults to true."),
      kinds: z
        .array(z.string().min(1))
        .optional()
        .describe(
          'Filter by span kind or dotted prefix, such as ["llm", "llm.retry", "tool", "approval.wait", "sidecar", "activity.job"].'
        ),
      actionCategories: z
        .array(z.enum(ACTION_CATEGORIES))
        .optional()
        .describe("Filter by canonical action category."),
      toolNames: z
        .array(z.string().min(1))
        .optional()
        .describe("Filter by exact span or tool name."),
      entityKind: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Filter by entity kind, such as "tool_call", "job", or "subagent".'
        ),
      statuses: z
        .array(z.enum(TRACE_SPAN_STATUSES))
        .optional()
        .describe("Filter by span lifecycle status."),
      minDurationMs: z
        .number()
        .min(0)
        .optional()
        .describe("Keep only spans with durationMs >= this threshold."),
      minTokens: z
        .number()
        .min(0)
        .optional()
        .describe("Keep only spans with totalTokens >= this threshold."),
      search: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Case-insensitive substring match against name, summary, or errorText."
        ),
      sortBy: z
        .enum(TRACE_SPAN_SORT_BY)
        .optional()
        .describe(
          'Sort order. Defaults to "started_at" ascending; other keys sort descending.'
        ),
      cursor: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Zero-based pagination offset."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(MAX_TOOL_QUERY_LIMIT)
        .optional()
        .describe(
          `Maximum spans to return (1-${MAX_TOOL_QUERY_LIMIT}, default ${DEFAULT_TOOL_QUERY_LIMIT}).`
        ),
    }),
    execute: async (input): Promise<TraceQueryToolOutput> => {
      const targetSessionId = input.sessionId ?? options.currentSessionId;
      const limit = Math.min(
        Math.max(input.limit ?? DEFAULT_TOOL_QUERY_LIMIT, 1),
        MAX_TOOL_QUERY_LIMIT
      );
      const page = await options.query.querySpans({
        sessionId: targetSessionId,
        includeSubagents: input.includeSubagents ?? true,
        ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
        ...(input.kinds === undefined ? {} : { kinds: input.kinds }),
        ...(input.actionCategories === undefined
          ? {}
          : { actionCategories: input.actionCategories }),
        ...(input.toolNames === undefined
          ? {}
          : { toolNames: input.toolNames }),
        ...(input.entityKind === undefined
          ? {}
          : { entityKind: input.entityKind }),
        ...(input.statuses === undefined ? {} : { statuses: input.statuses }),
        ...(input.minDurationMs === undefined
          ? {}
          : { minDurationMs: input.minDurationMs }),
        ...(input.minTokens === undefined
          ? {}
          : { minTokens: input.minTokens }),
        ...(input.search === undefined ? {} : { search: input.search }),
        ...(input.sortBy === undefined ? {} : { sortBy: input.sortBy }),
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
        limit,
      });

      if (page === null) {
        return {
          code: "error",
          output: { spans: [], totalCount: 0, hasMore: false },
          message: `Session "${targetSessionId}" was not found or has been deleted.`,
        };
      }

      // Enforce an 8 KB response budget so AI self-analysis never bloats context.
      const baseCursor = input.cursor ?? 0;
      const keptSpans = [];
      let bytes = 64;
      let trimmed = false;
      for (const span of page.spans) {
        const spanBytes = Buffer.byteLength(JSON.stringify(span), "utf-8") + 1;
        if (
          keptSpans.length > 0 &&
          bytes + spanBytes > MAX_TOOL_QUERY_RESPONSE_BYTES
        ) {
          trimmed = true;
          break;
        }
        keptSpans.push(span);
        bytes += spanBytes;
      }

      const hasMore = trimmed || page.hasMore;
      const nextCursor = hasMore ? baseCursor + keptSpans.length : undefined;

      return {
        code: "ok",
        output: {
          spans: keptSpans,
          totalCount: page.totalCount,
          hasMore,
          ...(nextCursor === undefined ? {} : { nextCursor }),
        },
      };
    },
  });

  const traceInspect = tool({
    description: [
      "Inspect full details of one Trace Span by spanId.",
      "Lazily loads bounded tool input/output payloads and, for LLM spans, request metadata and optional prompt section text.",
      "Use this only for specific spans identified via trace-overview or trace-query.",
    ].join("\n"),
    inputSchema: z.object({
      sessionId: z
        .string()
        .min(1)
        .optional()
        .describe("Target session id. Defaults to the current session."),
      spanId: z.string().min(1).describe("The spanId to inspect."),
      includeRequestBodies: z
        .boolean()
        .optional()
        .describe(
          "For LLM spans, also load truncated prompt section bodies and declared tool names. Defaults to false."
        ),
      maxChars: z
        .number()
        .int()
        .min(MIN_INSPECT_MAX_CHARS)
        .max(MAX_INSPECT_MAX_CHARS)
        .optional()
        .describe(
          `Maximum characters for returned tool output or prompt sections (${MIN_INSPECT_MAX_CHARS}-${MAX_INSPECT_MAX_CHARS}, default ${DEFAULT_INSPECT_MAX_CHARS}).`
        ),
    }),
    execute: async ({
      sessionId,
      spanId,
      includeRequestBodies,
      maxChars,
    }): Promise<TraceInspectToolOutput> => {
      const targetSessionId = sessionId ?? options.currentSessionId;
      const clampedChars = Math.min(
        Math.max(maxChars ?? DEFAULT_INSPECT_MAX_CHARS, MIN_INSPECT_MAX_CHARS),
        MAX_INSPECT_MAX_CHARS
      );
      const detail = await options.query.getSpanDetail({
        sessionId: targetSessionId,
        spanId,
        includeRequestBodies: includeRequestBodies ?? false,
        maxChars: clampedChars,
      });

      if (detail === null) {
        return {
          code: "error",
          output: {
            span: {
              spanId,
              traceId: "",
              parentSpanId: null,
              sessionId: targetSessionId,
              rootSessionId: targetSessionId,
              kind: "unknown",
              name: "unknown",
              status: "error",
              startedAt: 0,
              endedAt: 0,
              durationMs: 0,
              waitMs: 0,
              inputTokens: 0,
              outputTokens: 0,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              reasoningTokens: 0,
              totalTokens: 0,
              eventSeq: -1,
            },
          },
          message: `Span "${spanId}" was not found in session "${targetSessionId}".`,
        };
      }

      return {
        code: "ok",
        output: detail,
      };
    },
  });

  return {
    "trace-overview": traceOverview,
    "trace-query": traceQuery,
    "trace-inspect": traceInspect,
  };
}
