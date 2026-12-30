import type {
  TraceOverview,
  TraceQueryPage,
  TraceRecentSessionEntry,
  TraceSpanDetail,
  TraceSpanRecord,
} from "@workspace/agent-client";
import { describe, expect, test, vi } from "vitest";

import { createTraceTools } from "../../src/tools/trace";
import type { TraceQueryPort } from "../../src/trace/query-port";

function makeSpan(index: number, summary = ""): TraceSpanRecord {
  const startedAt = 1000 + index * 100;
  return {
    spanId: `span-${index}`,
    traceId: "trace-1",
    parentSpanId: null,
    sessionId: "session-1",
    rootSessionId: "session-1",
    kind: "tool",
    name: "bash",
    status: "done",
    startedAt,
    endedAt: startedAt + 50,
    durationMs: 50,
    waitMs: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    eventSeq: index + 1,
    ...(summary === "" ? {} : { summary }),
  };
}

function makeOverview(sessionId: string): TraceOverview {
  const summary = {
    scope: "self" as const,
    wallDurationMs: 1000,
    activeDurationMs: 1000,
    waitTimeMs: 0,
    modelTimeMs: 0,
    toolTimeMs: 100,
    toolWallTimeMs: 100,
    hookAndJudgeTimeMs: 0,
    sidecarTimeMs: 0,
    spanCount: 1,
    retryCount: 0,
    errorCount: 0,
    tokens: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      total: 0,
    },
    cacheHitRate: 0,
    segments: [],
  };
  return {
    sessionId,
    title: sessionId,
    sessionKind: "main",
    self: summary,
    total: { ...summary, scope: "total" },
    sidecars: [],
    subagents: [],
    byActionCategory: [],
    slowestTools: [],
    largestOutputs: [],
    expensiveTurns: [],
    recentErrors: [],
    activeSpans: [],
  };
}

const RECENT: TraceRecentSessionEntry = {
  sessionId: "old-session",
  title: "Old session",
  kind: "main",
  status: "idle",
  updatedAt: 1000,
  spanCount: 3,
  totalDurationMs: 900,
  totalTokens: 42,
  errorCount: 0,
};

type ToolResult = { code: string; output: unknown; message?: string };

async function run(tool: unknown, input: Record<string, unknown>) {
  const { execute } = tool as {
    execute: (input: unknown, options: unknown) => Promise<ToolResult>;
  };
  return await execute(input, { toolCallId: "call-1", messages: [] });
}

function makePort(overrides: {
  getOverview?: TraceQueryPort["getOverview"];
  querySpans?: TraceQueryPort["querySpans"];
  getSpanDetail?: TraceQueryPort["getSpanDetail"];
  listRecentSessions?: TraceQueryPort["listRecentSessions"];
}): TraceQueryPort {
  return {
    getOverview:
      overrides.getOverview ??
      (({ sessionId }) =>
        Promise.resolve(
          sessionId === "missing" ? null : makeOverview(sessionId)
        )),
    querySpans: overrides.querySpans ?? (() => Promise.resolve(null)),
    getSpanDetail: overrides.getSpanDetail ?? (() => Promise.resolve(null)),
    listRecentSessions:
      overrides.listRecentSessions ?? (() => Promise.resolve([RECENT])),
  };
}

describe("AI Trace self-analysis tools", () => {
  test("defaults trace-overview to the current session and handles list-recent and missing sessions", async () => {
    const getOverview = vi.fn<TraceQueryPort["getOverview"]>(({ sessionId }) =>
      Promise.resolve(sessionId === "missing" ? null : makeOverview(sessionId))
    );
    const listRecentSessions = vi.fn<TraceQueryPort["listRecentSessions"]>(() =>
      Promise.resolve([RECENT])
    );
    const tools = createTraceTools({
      query: makePort({ getOverview, listRecentSessions }),
      currentSessionId: "current-session",
    });

    const current = await run(tools["trace-overview"], {});
    const recent = await run(tools["trace-overview"], {
      sessionId: "list-recent",
    });
    const missing = await run(tools["trace-overview"], {
      sessionId: "missing",
    });
    await run(tools["trace-overview"], {
      includeSubagents: false,
    });

    expect({
      currentCode: current.code,
      currentSessionId: (current.output as TraceOverview).sessionId,
      recentSessions: (recent.output as { recentSessions: unknown })
        .recentSessions,
      missingCode: missing.code,
      missingMessage: missing.message,
      missingOutput: missing.output,
      includedSubagents: getOverview.mock.calls.map(
        ([input]) => input.includeSubagents
      ),
    }).toStrictEqual({
      currentCode: "ok",
      currentSessionId: "current-session",
      recentSessions: [RECENT],
      missingCode: "error",
      missingMessage: 'Session "missing" was not found or has been deleted.',
      missingOutput: { recentSessions: [] },
      includedSubagents: [true, true, false],
    });
  });

  test("clamps trace-query input and returns a cursor when the 8 KB budget trims a page", async () => {
    const spans = Array.from({ length: 20 }, (_, index) =>
      makeSpan(index, "x".repeat(1500))
    );
    const page: TraceQueryPage = {
      spans,
      totalCount: 20,
      hasMore: false,
    };
    const querySpans = vi.fn<TraceQueryPort["querySpans"]>(() =>
      Promise.resolve(page)
    );
    const tools = createTraceTools({
      query: makePort({ querySpans }),
      currentSessionId: "current-session",
    });

    const result = await run(tools["trace-query"], {
      kinds: ["tool"],
      toolNames: ["bash"],
      sortBy: "duration_ms",
      cursor: 5,
      limit: 500,
    });

    const output = result.output as {
      spans: TraceSpanRecord[];
      totalCount: number;
      hasMore: boolean;
      nextCursor?: number;
    };
    const [input] = querySpans.mock.calls[0]!;
    expect({
      code: result.code,
      limit: input.limit,
      cursor: input.cursor,
      kinds: input.kinds,
      toolNames: input.toolNames,
      sortBy: input.sortBy,
      totalCount: output.totalCount,
      keptCount: output.spans.length,
      hasMore: output.hasMore,
      nextCursor: output.nextCursor,
      withinBudget:
        Buffer.byteLength(JSON.stringify(output.spans), "utf-8") <= 8 * 1024,
    }).toStrictEqual({
      code: "ok",
      limit: 50,
      cursor: 5,
      kinds: ["tool"],
      toolNames: ["bash"],
      sortBy: "duration_ms",
      totalCount: 20,
      keptCount: 4,
      hasMore: true,
      nextCursor: 9,
      withinBudget: true,
    });
  });

  test("clamps trace-inspect payload size, defaults request bodies off, and reports missing rows", async () => {
    const detail: TraceSpanDetail = {
      span: makeSpan(1),
      toolInput: { command: "echo hi" },
      toolOutput: "ok",
    };
    const getSpanDetail = vi.fn<TraceQueryPort["getSpanDetail"]>(({ spanId }) =>
      Promise.resolve(spanId === "span-1" ? detail : null)
    );
    const tools = createTraceTools({
      query: makePort({ getSpanDetail }),
      currentSessionId: "current-session",
    });

    const found = await run(tools["trace-inspect"], {
      spanId: "span-1",
      maxChars: 99_999,
    });
    await run(tools["trace-inspect"], {
      spanId: "span-1",
      includeRequestBodies: true,
      maxChars: 1,
    });
    const missing = await run(tools["trace-inspect"], { spanId: "gone" });

    expect({
      code: found.code,
      detail: found.output,
      maxCharsCalls: getSpanDetail.mock.calls.map(([input]) => input.maxChars),
      requestBodyCalls: getSpanDetail.mock.calls.map(
        ([input]) => input.includeRequestBodies
      ),
      missingCode: missing.code,
      missingMessage: missing.message,
    }).toStrictEqual({
      code: "ok",
      detail,
      maxCharsCalls: [12_000, 200, 4000],
      requestBodyCalls: [false, true, false],
      missingCode: "error",
      missingMessage: 'Span "gone" was not found in session "current-session".',
    });
  });
});
