import { stat } from "node:fs/promises";
import { join } from "node:path";

import { readRequestObject } from "@workspace/agent";
import type { TraceQueryPort } from "@workspace/agent";
import { isAgentToolPart } from "@workspace/agent-client";
import type {
  ActionCategory,
  AgentStep,
  AgentToolSet,
  TraceActionCategorySummary,
  TraceExpensiveTurn,
  TraceOverview,
  TracePromptSectionDetail,
  TraceQueryInput,
  TraceQueryPage,
  TraceRecentSessionEntry,
  TraceScopeSummary,
  TraceSidecarSummary,
  TraceSpanDetail,
  TraceSpanHighlight,
  TraceSpanRecord,
  TraceSubagentSummary,
  TraceSummarySegment,
} from "@workspace/agent-client";
import type { Database } from "@workspace/db";
import {
  memory_dream_run_table,
  session_table,
  trace_span_table,
} from "@workspace/db";
import { desc, inArray, isNull, sql } from "drizzle-orm";

import type { DataPaths } from "../config";
import type { MemoryAdapter } from "../memory/adapter";
import type { PluginModelContextStore } from "../plugin/canvas/model-context-store";
import type { SQLiteStore } from "../storage/sqlite-store";
import { readSessionContextBreakdown } from "./context-breakdown";

const DEFAULT_QUERY_LIMIT = 100;
const MAX_QUERY_LIMIT = 300;
const DEFAULT_RECENT_LIMIT = 20;
const MAX_RECENT_LIMIT = 50;
const DEFAULT_DETAIL_MAX_CHARS = 8000;
const MAX_DETAIL_MAX_CHARS = 32_000;
const TOP_HIGHLIGHTS = 10;

export interface TraceQueryServiceDeps {
  readonly db: Database;
  readonly store: SQLiteStore;
  readonly paths: DataPaths;
  readonly memoryAdapter?: Pick<MemoryAdapter, "getSessionSnapshotBreakdown">;
  readonly pluginModelContext?: Pick<PluginModelContextStore, "list">;
  readonly resolveDelegatedBotLabel?: (
    botId: string
  ) => Promise<{ name: string; avatarPath: string | null } | null>;
}

/** Merge overlapping `[start, end]` intervals and return total covered milliseconds. */
function mergeIntervalsMs(intervals: readonly [number, number][]): number {
  const valid = intervals.filter(
    ([start, end]) =>
      Number.isFinite(start) && Number.isFinite(end) && end > start
  );
  if (valid.length === 0) {
    return 0;
  }
  valid.sort((a, b) => a[0] - b[0]);
  let total = 0;
  let [curStart, curEnd] = valid[0]!;
  for (let i = 1; i < valid.length; i += 1) {
    const [nextStart, nextEnd] = valid[i]!;
    if (nextStart <= curEnd) {
      curEnd = Math.max(curEnd, nextEnd);
    } else {
      total += curEnd - curStart;
      curStart = nextStart;
      curEnd = nextEnd;
    }
  }
  return Math.max(0, Math.round(total + (curEnd - curStart)));
}

/** Match a span kind against exact names or dotted prefixes (`sidecar` -> `sidecar.*`). */
function matchesKindFilter(
  spanKind: string,
  filters: readonly string[]
): boolean {
  for (const raw of filters) {
    const base = raw.endsWith(".*") ? raw.slice(0, -2) : raw;
    if (spanKind === base || spanKind.startsWith(`${base}.`)) {
      return true;
    }
  }
  return false;
}

function isTokenBearingLeafKind(kind: string): boolean {
  return (
    kind !== "run" &&
    kind !== "turn" &&
    kind !== "activity.subagent" &&
    kind !== "activity.job" &&
    kind !== "activity.timer"
  );
}

function computeCacheHitRate(
  inputTokens: number,
  cacheReadTokens: number
): number {
  const denominator = Math.max(inputTokens, cacheReadTokens);
  if (denominator <= 0 || cacheReadTokens <= 0) {
    return 0;
  }
  return Math.min(1, cacheReadTokens / denominator);
}

function truncateHeadTail(
  text: string,
  maxChars: number,
  bytes: number
): string {
  if (text.length <= maxChars) {
    return text;
  }
  if (maxChars < 120) {
    return `${text.slice(0, Math.max(0, maxChars - 1))}…`;
  }
  const headChars = Math.floor(maxChars * 0.6);
  const tailChars = Math.max(20, maxChars - headChars - 48);
  const omitted = text.length - headChars - tailChars;
  if (omitted <= 0) {
    return text.slice(0, maxChars);
  }
  return `${text.slice(0, headChars)}\n… [truncated ${omitted} chars of ${bytes} bytes] …\n${text.slice(-tailChars)}`;
}

function truncateValue(
  value: unknown,
  maxChars: number
): { value: unknown; truncated: boolean; bytes: number } {
  if (value === undefined) {
    return { value: undefined, truncated: false, bytes: 0 };
  }
  if (typeof value === "string") {
    const bytes = Buffer.byteLength(value, "utf-8");
    if (value.length <= maxChars) {
      return { value, truncated: false, bytes };
    }
    return {
      value: truncateHeadTail(value, maxChars, bytes),
      truncated: true,
      bytes,
    };
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return { value: "[unserializable]", truncated: false, bytes: 0 };
  }
  const bytes = Buffer.byteLength(serialized, "utf-8");
  if (serialized.length <= maxChars) {
    return { value, truncated: false, bytes };
  }
  return {
    value: truncateHeadTail(serialized, maxChars, bytes),
    truncated: true,
    bytes,
  };
}

function spanToHighlight(span: TraceSpanRecord): TraceSpanHighlight {
  return {
    spanId: span.spanId,
    sessionId: span.sessionId,
    ...(span.turnId === undefined ? {} : { turnId: span.turnId }),
    kind: span.kind,
    name: span.name,
    status: span.status,
    durationMs: span.durationMs,
    totalTokens: span.totalTokens,
    ...(span.outputBytes === undefined
      ? {}
      : { outputBytes: span.outputBytes }),
    ...(span.summary === undefined ? {} : { summary: span.summary }),
    ...(span.errorText === undefined ? {} : { errorText: span.errorText }),
  };
}

/** Synthesize `sidecar.dreaming` spans for memory dreaming runs referencing a session. */
async function listDreamingSpansForSession(
  db: Database,
  sessionId: string
): Promise<TraceSpanRecord[]> {
  const rows = await db
    .select()
    .from(memory_dream_run_table)
    .orderBy(desc(memory_dream_run_table.startedAt))
    .limit(50);

  const out: TraceSpanRecord[] = [];
  for (const row of rows) {
    if (!Array.isArray(row.sessionIds) || !row.sessionIds.includes(sessionId)) {
      continue;
    }
    const startedAt = row.startedAt.getTime();
    const isRunning = row.status === "running";
    const endedAt = row.finishedAt
      ? row.finishedAt.getTime()
      : Math.max(startedAt, Date.now());
    const { usage } = row;
    out.push({
      spanId: `dream:${row.id}`,
      traceId: row.id.replaceAll("-", "").padEnd(32, "0").slice(0, 32),
      parentSpanId: null,
      sessionId,
      rootSessionId: sessionId,
      kind: "sidecar.dreaming",
      name: "memory-dreaming",
      actionCategory: "memory",
      status:
        row.status === "failed" ? "error" : isRunning ? "running" : "done",
      entityKind: "dream_run",
      entityId: row.id,
      startedAt,
      endedAt,
      durationMs: Math.max(0, endedAt - startedAt),
      waitMs: 0,
      ...(row.modelProviderId ? { providerId: row.modelProviderId } : {}),
      ...(row.modelId ? { modelId: row.modelId } : {}),
      inputTokens: usage?.inputTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      totalTokens: usage?.totalTokens ?? 0,
      ...(row.summary ? { summary: row.summary } : {}),
      ...(row.error ? { errorText: row.error } : {}),
      attrs: {
        scope: row.scope,
        scopeId: row.scopeId,
        trigger: row.trigger,
      },
      eventSeq: -1,
      ...(isRunning ? { isLive: true } : {}),
    });
  }

  return out;
}

function summarizeScope(input: {
  scope: "self" | "total";
  sessionId: string;
  ancestorSessionIds: ReadonlySet<string>;
  spans: readonly TraceSpanRecord[];
}): TraceScopeSummary {
  const { scope, sessionId, ancestorSessionIds, spans } = input;

  const runIntervals: [number, number][] = [];
  const turnIntervals: [number, number][] = [];
  const allIntervals: [number, number][] = [];
  const waitIntervals: [number, number][] = [];
  const subagentIntervals: [number, number][] = [];

  const parentIdsWithToolExec = new Set<string>();
  for (const span of spans) {
    if (span.kind === "tool.exec" && span.parentSpanId !== null) {
      parentIdsWithToolExec.add(span.parentSpanId);
    }
  }

  let modelTimeMs = 0;
  let toolTimeMs = 0;
  const toolIntervals: [number, number][] = [];
  let hookAndJudgeTimeMs = 0;
  let sidecarTimeMs = 0;
  // Self-only slices prevent Total segments from double-counting child subagent time.
  let selfModelTimeMs = 0;
  const selfToolIntervals: [number, number][] = [];
  let selfHookAndJudgeTimeMs = 0;
  let selfSidecarTimeMs = 0;
  let retryCount = 0;
  let errorCount = 0;

  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let reasoningTokens = 0;
  let totalTokens = 0;

  let ttftSum = 0;
  let ttftCount = 0;
  let tpotSum = 0;
  let tpotCount = 0;

  for (const span of spans) {
    const interval: [number, number] = [span.startedAt, span.endedAt];
    allIntervals.push(interval);

    const isChildSession =
      span.sessionId !== sessionId && !ancestorSessionIds.has(span.sessionId);

    if (span.kind === "run" || span.kind === "activity.subagent") {
      if (isChildSession) {
        subagentIntervals.push(interval);
      } else {
        runIntervals.push(interval);
      }
    } else if (span.kind === "turn" && !isChildSession) {
      turnIntervals.push(interval);
    }

    if (span.kind === "approval.wait") {
      waitIntervals.push(interval);
    } else if (span.kind === "llm" || span.kind === "llm.retry") {
      modelTimeMs += span.durationMs;
      if (!isChildSession) {
        selfModelTimeMs += span.durationMs;
      }
      if (span.kind === "llm.retry") {
        retryCount += 1;
      }
      if (span.ttftMs !== undefined) {
        ttftSum += span.ttftMs;
        ttftCount += 1;
      }
      if (span.tpotMs !== undefined) {
        tpotSum += span.tpotMs;
        tpotCount += 1;
      }
    } else if (
      span.kind === "tool.exec" ||
      (span.kind === "tool" && !parentIdsWithToolExec.has(span.spanId))
    ) {
      toolTimeMs += span.durationMs;
      toolIntervals.push(interval);
      if (!isChildSession) {
        selfToolIntervals.push(interval);
      }
    } else if (
      span.kind === "hook.pre" ||
      span.kind === "hook.post" ||
      span.kind === "approval.judge"
    ) {
      hookAndJudgeTimeMs += span.durationMs;
      if (!isChildSession) {
        selfHookAndJudgeTimeMs += span.durationMs;
      }
    } else if (span.kind.startsWith("sidecar.")) {
      sidecarTimeMs += span.durationMs;
      if (!isChildSession) {
        selfSidecarTimeMs += span.durationMs;
      }
    }

    if (span.status === "error") {
      errorCount += 1;
    }

    if (isTokenBearingLeafKind(span.kind)) {
      inputTokens += span.inputTokens;
      outputTokens += span.outputTokens;
      cacheReadTokens += span.cacheReadTokens;
      cacheWriteTokens += span.cacheWriteTokens;
      reasoningTokens += span.reasoningTokens;
      totalTokens += span.totalTokens;
    }
  }

  // A parked Run ends before its approval wait spans end. Include those wait
  // intervals so the wall covers the gap and the active/wait split stays exact.
  const wallDurationMs =
    runIntervals.length > 0 ||
    (scope === "total" && subagentIntervals.length > 0)
      ? mergeIntervalsMs(
          scope === "total"
            ? [...runIntervals, ...subagentIntervals, ...waitIntervals]
            : [...runIntervals, ...waitIntervals]
        )
      : turnIntervals.length > 0
        ? mergeIntervalsMs([...turnIntervals, ...waitIntervals])
        : mergeIntervalsMs(allIntervals);

  const waitTimeMs = Math.min(wallDurationMs, mergeIntervalsMs(waitIntervals));
  const activeDurationMs = Math.max(0, wallDurationMs - waitTimeMs);
  const toolWallTimeMs = mergeIntervalsMs(toolIntervals);
  const subagentTimeMs =
    scope === "total" ? mergeIntervalsMs(subagentIntervals) : 0;

  const segModelMs = scope === "total" ? selfModelTimeMs : modelTimeMs;
  const segToolWallMs =
    scope === "total" ? mergeIntervalsMs(selfToolIntervals) : toolWallTimeMs;
  const segHookJudgeMs =
    scope === "total" ? selfHookAndJudgeTimeMs : hookAndJudgeTimeMs;
  const segSidecarMs = scope === "total" ? selfSidecarTimeMs : sidecarTimeMs;

  const segments: TraceSummarySegment[] = [];
  if (segModelMs > 0) {
    segments.push({
      key: "model",
      label: "Model",
      ms: segModelMs,
      tone: "model",
    });
  }
  if (segToolWallMs > 0) {
    segments.push({
      key: "tools",
      label: "Tools",
      ms: segToolWallMs,
      tone: "tools",
    });
  }
  if (segHookJudgeMs > 0) {
    segments.push({
      key: "hooks",
      label: "Hooks & Judge",
      ms: segHookJudgeMs,
      tone: "hooks",
    });
  }
  if (segSidecarMs > 0) {
    segments.push({
      key: "sidecar",
      label: "Sidecars",
      ms: segSidecarMs,
      tone: "sidecar",
    });
  }
  if (subagentTimeMs > 0) {
    segments.push({
      key: "subagent",
      label: "Subagents",
      ms: subagentTimeMs,
      tone: "subagent",
    });
  }
  const accountedActive =
    segModelMs + segToolWallMs + segHookJudgeMs + segSidecarMs + subagentTimeMs;
  const otherMs = Math.max(0, activeDurationMs - accountedActive);
  if (otherMs > 0) {
    segments.push({
      key: "other",
      label: "Orchestration",
      ms: otherMs,
      tone: "other",
    });
  }
  if (waitTimeMs > 0) {
    segments.push({
      key: "wait",
      label: "Approval Wait",
      ms: waitTimeMs,
      tone: "wait",
    });
  }

  return {
    scope,
    wallDurationMs,
    activeDurationMs,
    waitTimeMs,
    modelTimeMs,
    toolTimeMs,
    toolWallTimeMs,
    hookAndJudgeTimeMs,
    sidecarTimeMs,
    spanCount: spans.length,
    retryCount,
    errorCount,
    tokens: {
      input: inputTokens,
      output: outputTokens,
      cacheRead: cacheReadTokens,
      cacheWrite: cacheWriteTokens,
      reasoning: reasoningTokens,
      total: totalTokens,
    },
    cacheHitRate: computeCacheHitRate(inputTokens, cacheReadTokens),
    ...(ttftCount > 0 ? { avgTtftMs: Math.round(ttftSum / ttftCount) } : {}),
    ...(tpotCount > 0 ? { avgTpotMs: tpotSum / tpotCount } : {}),
    segments,
  };
}

/** Create the server-side read-only Trace query service. */
export function createTraceQueryService(
  deps: TraceQueryServiceDeps
): TraceQueryPort {
  const { db, store, paths } = deps;

  async function loadMergedSpans(input: {
    sessionId: string;
    includeSubagents: boolean;
  }): Promise<{
    session: NonNullable<Awaited<ReturnType<SQLiteStore["getSessionById"]>>>;
    ancestorSessionIds: Set<string>;
    spans: TraceSpanRecord[];
  } | null> {
    const session = await store.getSessionById(input.sessionId);
    if (session === null) {
      return null;
    }

    const [segments, subtreeIds] = await Promise.all([
      store.resolveBranchSegments(input.sessionId),
      input.includeSubagents
        ? store.listSessionSubtreeIds(input.sessionId)
        : Promise.resolve([input.sessionId]),
    ]);
    const ancestorSegments = segments.filter(
      (segment) => segment.sessionId !== input.sessionId
    );
    const ancestorSessionIds = new Set(
      ancestorSegments.map((segment) => segment.sessionId)
    );

    const [persisted, dreaming] = await Promise.all([
      store.traceSpans.listSpansForSession({
        sessionId: input.sessionId,
        includeSubagents: input.includeSubagents,
        subtreeSessionIds: subtreeIds,
        ancestorSegments,
      }),
      listDreamingSpansForSession(db, input.sessionId),
    ]);
    const live = store.liveSpans.listLiveSpans({
      sessionId: input.sessionId,
      includeSubagents: input.includeSubagents,
    });

    const byKey = new Map<string, TraceSpanRecord>();
    for (const span of persisted) {
      byKey.set(`${span.sessionId}\0${span.spanId}`, span);
    }
    for (const span of dreaming) {
      const key = `${span.sessionId}\0${span.spanId}`;
      if (!byKey.has(key)) {
        byKey.set(key, span);
      }
    }
    for (const span of live) {
      const key = `${span.sessionId}\0${span.spanId}`;
      if (!byKey.has(key)) {
        byKey.set(key, span);
      }
    }

    const spans = [...byKey.values()].toSorted(
      (a, b) => a.startedAt - b.startedAt || a.eventSeq - b.eventSeq
    );

    return { session, ancestorSessionIds, spans };
  }

  return {
    async getOverview(input): Promise<TraceOverview | null> {
      const includeSubagents = input.includeSubagents ?? true;
      const loaded = await loadMergedSpans({
        sessionId: input.sessionId,
        includeSubagents,
      });
      if (loaded === null) {
        return null;
      }

      const { session, ancestorSessionIds, spans } = loaded;
      const selfSpans = spans.filter(
        (span) =>
          span.sessionId === input.sessionId ||
          ancestorSessionIds.has(span.sessionId)
      );

      const self = summarizeScope({
        scope: "self",
        sessionId: input.sessionId,
        ancestorSessionIds,
        spans: selfSpans,
      });
      const total = summarizeScope({
        scope: "total",
        sessionId: input.sessionId,
        ancestorSessionIds,
        spans,
      });

      // Sidecars breakdown (including Approval Judge sidecar calls).
      const sidecarMap = new Map<string, TraceSidecarSummary>();
      for (const span of spans) {
        if (
          !span.kind.startsWith("sidecar.") &&
          span.kind !== "approval.judge"
        ) {
          continue;
        }
        const entry = sidecarMap.get(span.kind) ?? {
          kind: span.kind,
          count: 0,
          durationMs: 0,
          totalTokens: 0,
          errorCount: 0,
        };
        entry.count += 1;
        entry.durationMs += span.durationMs;
        entry.totalTokens += span.totalTokens;
        if (span.status === "error") {
          entry.errorCount += 1;
        }
        sidecarMap.set(span.kind, entry);
      }

      // Subagent summaries.
      const childSessions = await store.listChildSessions(input.sessionId);
      const childMeta = new Map(
        childSessions
          .filter((child) => child.deletedAt === null)
          .map((child) => [child.id, child])
      );
      const childSpanGroups = new Map<string, TraceSpanRecord[]>();
      for (const span of spans) {
        if (
          span.sessionId === input.sessionId ||
          ancestorSessionIds.has(span.sessionId)
        ) {
          continue;
        }
        const group = childSpanGroups.get(span.sessionId) ?? [];
        group.push(span);
        childSpanGroups.set(span.sessionId, group);
      }
      const subagentIds = new Set<string>([
        ...childMeta.keys(),
        ...childSpanGroups.keys(),
      ]);
      const subagents: TraceSubagentSummary[] = [];
      for (const childId of subagentIds) {
        const meta = childMeta.get(childId);
        const childSpans = childSpanGroups.get(childId) ?? [];
        if (meta === undefined && childSpans.length === 0) {
          continue;
        }
        const summary = summarizeScope({
          scope: "self",
          sessionId: childId,
          ancestorSessionIds: new Set(),
          spans: childSpans,
        });
        let displayName = meta?.subagentName ?? meta?.title ?? childId;
        if (meta?.delegateBotId && deps.resolveDelegatedBotLabel) {
          const label = await deps
            .resolveDelegatedBotLabel(meta.delegateBotId)
            .catch(() => null);
          if (label?.name) {
            displayName = `${displayName} (${label.name})`;
          }
        }
        subagents.push({
          sessionId: childId,
          name: displayName,
          ...(meta?.delegateBotId ? { delegateBotId: meta.delegateBotId } : {}),
          status: childSpans.some((s) => s.status === "running")
            ? "running"
            : (meta?.status ?? "done"),
          durationMs: summary.wallDurationMs,
          totalTokens: summary.tokens.total,
          cacheHitRate: summary.cacheHitRate,
          spanCount: childSpans.length,
          errorCount: summary.errorCount,
        });
      }
      subagents.sort(
        (a, b) => b.durationMs - a.durationMs || b.totalTokens - a.totalTokens
      );

      // Tool action categories & slowest tools.
      const parentToolIds = new Set<string>();
      for (const span of spans) {
        if (span.kind === "tool") {
          parentToolIds.add(span.spanId);
        }
      }
      const toolSpans = spans.filter(
        (span) =>
          span.kind === "tool" ||
          (span.kind === "tool.exec" &&
            (span.parentSpanId === null ||
              !parentToolIds.has(span.parentSpanId)))
      );

      const categoryMap = new Map<ActionCategory, TraceActionCategorySummary>();
      for (const span of toolSpans) {
        const category: ActionCategory = span.actionCategory ?? "other";
        const entry = categoryMap.get(category) ?? {
          category,
          count: 0,
          durationMs: 0,
          errorCount: 0,
          outputBytes: 0,
        };
        entry.count += 1;
        entry.durationMs += span.durationMs;
        if (span.status === "error" || span.status === "denied") {
          entry.errorCount += 1;
        }
        entry.outputBytes += span.outputBytes ?? 0;
        categoryMap.set(category, entry);
      }

      const slowestTools = [...toolSpans]
        .toSorted((a, b) => b.durationMs - a.durationMs)
        .slice(0, TOP_HIGHLIGHTS)
        .map(spanToHighlight);

      const largestOutputs = spans
        .filter(
          (span) =>
            (span.outputBytes ?? 0) > 0 &&
            (span.kind === "tool" ||
              span.kind === "tool.exec" ||
              span.kind === "activity.job")
        )
        .toSorted((a, b) => (b.outputBytes ?? 0) - (a.outputBytes ?? 0))
        .slice(0, TOP_HIGHLIGHTS)
        .map(spanToHighlight);

      // Expensive turns.
      const turnGroups = new Map<string, TraceSpanRecord[]>();
      for (const span of spans) {
        if (!span.turnId) {
          continue;
        }
        const key = `${span.sessionId}\0${span.turnId}`;
        const list = turnGroups.get(key) ?? [];
        list.push(span);
        turnGroups.set(key, list);
      }
      const expensiveTurns: TraceExpensiveTurn[] = [];
      for (const group of turnGroups.values()) {
        const first = group[0]!;
        const waitMs = mergeIntervalsMs(
          group
            .filter((s) => s.kind === "approval.wait")
            .map((s) => [s.startedAt, s.endedAt] as [number, number])
        );
        // A resumed turn can hold more than one Turn span. The union of its
        // spans covers approval waits that sit between two Runs.
        const durationMs = mergeIntervalsMs(
          group.map((s) => [s.startedAt, s.endedAt] as [number, number])
        );
        const activeDurationMs = Math.max(0, durationMs - waitMs);
        let turnTokens = 0;
        let turnRetries = 0;
        let turnErrors = 0;
        for (const s of group) {
          if (isTokenBearingLeafKind(s.kind)) {
            turnTokens += s.totalTokens;
          }
          if (s.kind === "llm.retry") {
            turnRetries += 1;
          }
          if (s.status === "error") {
            turnErrors += 1;
          }
        }
        expensiveTurns.push({
          turnId: first.turnId!,
          sessionId: first.sessionId,
          durationMs,
          activeDurationMs,
          waitTimeMs: waitMs,
          totalTokens: turnTokens,
          retryCount: turnRetries,
          errorCount: turnErrors,
        });
      }
      expensiveTurns.sort(
        (a, b) => b.totalTokens - a.totalTokens || b.durationMs - a.durationMs
      );

      const recentErrors = spans
        .filter((span) => span.status === "error" || span.status === "denied")
        .toSorted((a, b) => b.endedAt - a.endedAt)
        .slice(0, TOP_HIGHLIGHTS)
        .map(spanToHighlight);

      const activeSpans = spans.filter(
        (span) => span.isLive === true || span.status === "running"
      );

      const contextBreakdownRaw = await readSessionContextBreakdown(
        {
          store,
          paths,
          ...(deps.memoryAdapter === undefined
            ? {}
            : { memoryAdapter: deps.memoryAdapter }),
        },
        input.sessionId,
        deps.pluginModelContext
      ).catch(() => null);

      const startedAt =
        spans.length > 0
          ? Math.min(...spans.map((s) => s.startedAt))
          : undefined;
      const endedAt =
        spans.length > 0 ? Math.max(...spans.map((s) => s.endedAt)) : undefined;

      return {
        sessionId: session.id,
        title: session.title,
        sessionKind: session.kind,
        ...(startedAt === undefined ? {} : { startedAt }),
        ...(endedAt === undefined ? {} : { endedAt }),
        self,
        total,
        sidecars: [...sidecarMap.values()].toSorted(
          (a, b) => b.durationMs - a.durationMs
        ),
        subagents,
        byActionCategory: [...categoryMap.values()].toSorted(
          (a, b) => b.durationMs - a.durationMs
        ),
        slowestTools,
        largestOutputs,
        expensiveTurns: expensiveTurns.slice(0, TOP_HIGHLIGHTS),
        recentErrors,
        activeSpans,
        ...(contextBreakdownRaw === null
          ? {}
          : {
              contextBreakdown: {
                totalTokens: contextBreakdownRaw.totalTokens,
                categories: contextBreakdownRaw.categories.map((cat) => ({
                  key: cat.key,
                  tokens: cat.tokens,
                  share: cat.share,
                })),
              },
            }),
      };
    },

    async querySpans(input: TraceQueryInput): Promise<TraceQueryPage | null> {
      const includeSubagents = input.includeSubagents ?? true;
      const loaded = await loadMergedSpans({
        sessionId: input.sessionId,
        includeSubagents,
      });
      if (loaded === null) {
        return null;
      }

      const kindFilters = input.kinds?.filter((k) => k.length > 0);
      const actionSet =
        input.actionCategories && input.actionCategories.length > 0
          ? new Set(input.actionCategories)
          : undefined;
      const toolNameSet =
        input.toolNames && input.toolNames.length > 0
          ? new Set(input.toolNames)
          : undefined;
      const statusSet =
        input.statuses && input.statuses.length > 0
          ? new Set(input.statuses)
          : undefined;
      const searchLower = input.search?.trim().toLowerCase();

      const filtered = loaded.spans.filter((span) => {
        if (input.turnId !== undefined && span.turnId !== input.turnId) {
          return false;
        }
        if (
          kindFilters &&
          kindFilters.length > 0 &&
          !matchesKindFilter(span.kind, kindFilters)
        ) {
          return false;
        }
        if (
          actionSet !== undefined &&
          (span.actionCategory === undefined ||
            !actionSet.has(span.actionCategory))
        ) {
          return false;
        }
        if (toolNameSet !== undefined && !toolNameSet.has(span.name)) {
          return false;
        }
        if (
          input.entityKind !== undefined &&
          span.entityKind !== input.entityKind
        ) {
          return false;
        }
        if (statusSet !== undefined && !statusSet.has(span.status)) {
          return false;
        }
        if (
          input.minDurationMs !== undefined &&
          span.durationMs < input.minDurationMs
        ) {
          return false;
        }
        if (
          input.minTokens !== undefined &&
          span.totalTokens < input.minTokens
        ) {
          return false;
        }
        if (searchLower && searchLower.length > 0) {
          const hay = [
            span.name,
            span.kind,
            span.summary ?? "",
            span.errorText ?? "",
            span.entityId ?? "",
          ]
            .join("\n")
            .toLowerCase();
          if (!hay.includes(searchLower)) {
            return false;
          }
        }
        return true;
      });

      const sortBy = input.sortBy ?? "started_at";
      filtered.sort((a, b) => {
        if (sortBy === "duration_ms") {
          return b.durationMs - a.durationMs || a.startedAt - b.startedAt;
        }
        if (sortBy === "total_tokens") {
          return b.totalTokens - a.totalTokens || a.startedAt - b.startedAt;
        }
        if (sortBy === "output_bytes") {
          return (
            (b.outputBytes ?? 0) - (a.outputBytes ?? 0) ||
            a.startedAt - b.startedAt
          );
        }
        return a.startedAt - b.startedAt || a.eventSeq - b.eventSeq;
      });

      const cursor = Math.max(0, Math.trunc(input.cursor ?? 0));
      const limit = Math.min(
        Math.max(Math.trunc(input.limit ?? DEFAULT_QUERY_LIMIT), 1),
        MAX_QUERY_LIMIT
      );
      const totalCount = filtered.length;
      const pageSpans = filtered.slice(cursor, cursor + limit);
      const hasMore = cursor + pageSpans.length < totalCount;

      return {
        spans: pageSpans,
        totalCount,
        hasMore,
        ...(hasMore ? { nextCursor: cursor + pageSpans.length } : {}),
      };
    },

    async getSpanDetail(input): Promise<TraceSpanDetail | null> {
      const session = await store.getSessionById(input.sessionId);
      if (session === null) {
        return null;
      }

      const [segments, subtreeIds] = await Promise.all([
        store.resolveBranchSegments(input.sessionId),
        store.listSessionSubtreeIds(input.sessionId),
      ]);
      const ancestorSessionIds = new Set(
        segments.map((s) => s.sessionId).filter((id) => id !== input.sessionId)
      );
      const allowedSessionIds = [
        ...new Set([
          input.sessionId,
          ...segments.map((s) => s.sessionId),
          ...subtreeIds,
        ]),
      ];

      let span =
        store.liveSpans.findLiveSpan({
          spanId: input.spanId,
          allowedSessionIds,
        }) ??
        (await store.traceSpans.findSpan({
          sessionId: input.sessionId,
          spanId: input.spanId,
          allowedSessionIds,
        }));

      if (span === null && input.spanId.startsWith("dream:")) {
        const dreaming = await listDreamingSpansForSession(db, input.sessionId);
        span = dreaming.find((s) => s.spanId === input.spanId) ?? null;
      }

      if (span === null) {
        return null;
      }

      const maxChars = Math.min(
        Math.max(Math.trunc(input.maxChars ?? DEFAULT_DETAIL_MAX_CHARS), 200),
        MAX_DETAIL_MAX_CHARS
      );

      const detail: TraceSpanDetail = { span };

      if (!span.turnId) {
        return detail;
      }

      const needsStepSnapshot =
        span.kind === "tool" ||
        span.kind === "tool.exec" ||
        span.kind === "hook.pre" ||
        span.kind === "hook.post" ||
        span.kind.startsWith("approval.") ||
        span.kind === "llm" ||
        span.kind === "llm.retry";

      if (!needsStepSnapshot) {
        return detail;
      }

      // Query through `input.sessionId` for inherited Fork ancestor turns so
      // soft-deleted ancestors remain readable via Fork lineage resolution.
      const stepReadSessionId = ancestorSessionIds.has(span.sessionId)
        ? input.sessionId
        : span.sessionId;

      let step: AgentStep<AgentToolSet> | undefined;
      if (span.stepSeq !== undefined) {
        const narrow = await store
          .listTurnSteps({
            sessionId: stepReadSessionId,
            turnId: span.turnId,
            afterStepSeq: span.stepSeq - 1,
            limit: 3,
          })
          .catch(() => null);
        step = narrow?.steps.find((entry) =>
          span.stepId ? entry.step.id === span.stepId : true
        )?.step;
      }
      if (step === undefined) {
        const wider = await store
          .listTurnSteps({
            sessionId: stepReadSessionId,
            turnId: span.turnId,
            limit: 200,
          })
          .catch(() => null);
        step = wider?.steps.find((entry) =>
          span.stepId ? entry.step.id === span.stepId : true
        )?.step;
      }

      if (step === undefined) {
        return detail;
      }

      // Tool / hook / approval spans: extract bounded tool input & output.
      if (
        span.entityId &&
        (span.kind === "tool" ||
          span.kind === "tool.exec" ||
          span.kind === "hook.pre" ||
          span.kind === "hook.post" ||
          span.kind.startsWith("approval."))
      ) {
        const matchedPart = step.content.find(
          (part) => isAgentToolPart(part) && part.toolCallId === span.entityId
        );
        if (matchedPart && isAgentToolPart(matchedPart)) {
          const inputResult = truncateValue(matchedPart.input, maxChars);
          if (inputResult.value !== undefined) {
            detail.toolInput = inputResult.value;
          }
          const rawOutput =
            matchedPart.state === "output-error"
              ? matchedPart.errorText
              : matchedPart.output;
          if (rawOutput !== undefined) {
            const outputResult = truncateValue(rawOutput, maxChars);
            detail.toolOutput = outputResult.value;
            detail.toolOutputTruncated = outputResult.truncated;
            detail.toolOutputBytes = outputResult.bytes;
          }
        }
      }

      // LLM spans: extract Step Request metadata & optional deduplicated bodies.
      if (
        (span.kind === "llm" || span.kind === "llm.retry") &&
        step.type === "assistant" &&
        step.request
      ) {
        const req = step.request;
        const sessionDir = paths.getSessionDir(span.sessionId);
        const promptSections: TracePromptSectionDetail[] = [];
        let remainingChars = maxChars;
        let toolNames: string[] | undefined;

        for (const section of req.sections) {
          if (input.includeRequestBodies === true) {
            const text = await readRequestObject(
              sessionDir,
              section.sha256
            ).catch(() => undefined);
            if (text !== undefined) {
              const bytes = Buffer.byteLength(text, "utf-8");
              let content: string | undefined;
              if (remainingChars > 0) {
                if (text.length <= remainingChars) {
                  content = text;
                  remainingChars -= text.length;
                } else {
                  content = `${text.slice(0, Math.max(0, remainingChars - 1))}…`;
                  remainingChars = 0;
                }
              }
              promptSections.push({
                id: section.id,
                priority: section.priority,
                bytes,
                ...(content === undefined ? {} : { content }),
              });
              continue;
            }
          }
          const sectionBytes = /^[a-f0-9]{64}$/u.test(section.sha256)
            ? await stat(join(sessionDir, "requests", section.sha256)).then(
                (info) => info.size,
                () => 0
              )
            : 0;
          promptSections.push({
            id: section.id,
            priority: section.priority,
            bytes: sectionBytes,
          });
        }

        if (input.includeRequestBodies === true) {
          const toolsRaw = await readRequestObject(
            sessionDir,
            req.tools.sha256
          ).catch(() => undefined);
          if (toolsRaw !== undefined) {
            try {
              const parsed = JSON.parse(toolsRaw) as unknown;
              if (Array.isArray(parsed)) {
                toolNames = parsed
                  .map((entry) =>
                    typeof entry === "object" &&
                    entry !== null &&
                    typeof (entry as { name?: unknown }).name === "string"
                      ? (entry as { name: string }).name
                      : null
                  )
                  .filter((name): name is string => name !== null);
              }
            } catch {
              // Ignore malformed declared tools JSON.
            }
          }
        }

        detail.request = {
          model: req.model,
          ...(req.providerId === undefined
            ? {}
            : { providerId: req.providerId }),
          ...(req.effort === undefined ? {} : { effort: req.effort }),
          ...(req.approvalPolicy === undefined
            ? {}
            : { approvalPolicy: req.approvalPolicy }),
          promptBytes: req.prompt.bytes,
          toolsBytes: req.tools.bytes,
          ...(span.requestSummary === undefined
            ? {}
            : { summary: span.requestSummary }),
          promptSections,
          ...(toolNames === undefined ? {} : { toolNames }),
        };
      }

      return detail;
    },

    async listRecentSessions(input): Promise<TraceRecentSessionEntry[]> {
      const limit = Math.min(
        Math.max(Math.trunc(input?.limit ?? DEFAULT_RECENT_LIMIT), 1),
        MAX_RECENT_LIMIT
      );
      const sessions = await db
        .select()
        .from(session_table)
        .where(
          sql`${isNull(session_table.deletedAt)} AND ${inArray(session_table.kind, ["main", "side", "automation"])}`
        )
        .orderBy(desc(session_table.updatedAt))
        .limit(limit);

      if (sessions.length === 0) {
        return [];
      }

      const ids = sessions.map((s) => s.id);
      const aggRows = await db
        .select({
          rootSessionId: trace_span_table.rootSessionId,
          spanCount: sql<number>`count(*)`,
          runDurationMs: sql<number>`coalesce(sum(case when ${trace_span_table.kind} = 'run' then ${trace_span_table.durationMs} else 0 end), 0)`,
          totalTokens: sql<number>`coalesce(sum(case when ${trace_span_table.kind} not in ('run', 'turn', 'activity.subagent', 'activity.job', 'activity.timer') then ${trace_span_table.totalTokens} else 0 end), 0)`,
          errorCount: sql<number>`coalesce(sum(case when ${trace_span_table.status} = 'error' then 1 else 0 end), 0)`,
        })
        .from(trace_span_table)
        .where(inArray(trace_span_table.rootSessionId, ids))
        .groupBy(trace_span_table.rootSessionId);

      const aggBySession = new Map(
        aggRows.map((row) => [row.rootSessionId, row])
      );

      return sessions.map((session) => {
        const agg = aggBySession.get(session.id);
        return {
          sessionId: session.id,
          title: session.title,
          kind: session.kind,
          status: session.status,
          updatedAt: session.updatedAt.getTime(),
          spanCount: agg?.spanCount ?? 0,
          totalDurationMs: agg?.runDurationMs ?? 0,
          totalTokens: agg?.totalTokens ?? 0,
          errorCount: agg?.errorCount ?? 0,
        };
      });
    },
  };
}
