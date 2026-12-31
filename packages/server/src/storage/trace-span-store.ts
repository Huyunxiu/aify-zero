import { generateSpanId, generateTraceId } from "@workspace/agent-client";
import type {
  ActionCategory,
  ApprovalJudgeEventPayload,
  SessionEventRecord,
  TraceSpanEventPayload,
  TraceSpanRecord,
  TraceSpanStatus,
} from "@workspace/agent-client";
import type {
  Database,
  TraceSpanInsertModel,
  TraceSpanModel,
} from "@workspace/db";
import { trace_span_table } from "@workspace/db";
import { and, asc, eq, inArray, or } from "drizzle-orm";

import type { SessionEventLog } from "./event-log/types";
import type { SessionLocks } from "./session-lock";
import type { Transaction } from "./types";

const MAX_SUMMARY_CHARS = 200;
const MAX_ERROR_CHARS = 500;

function truncateText(
  value: string | undefined,
  maxChars: number
): string | null {
  if (value === undefined || value.length === 0) {
    return null;
  }
  return value.length <= maxChars ? value : `${value.slice(0, maxChars - 1)}…`;
}

/** Map one settled `trace.span` payload into a SQLite `trace_span` insert row. */
export function toTraceSpanInsertRow(input: {
  sessionId: string;
  eventSeq: number;
  runId?: string | null;
  turnId?: string | null;
  stepId?: string | null;
  stepSeq?: number | null;
  payload: TraceSpanEventPayload;
}): TraceSpanInsertModel {
  const { payload } = input;
  const { usage } = payload;
  const inputTokens = usage?.inputTokens ?? 0;
  const outputTokens = usage?.outputTokens ?? 0;
  const cacheReadTokens = usage?.cacheReadTokens ?? 0;
  const cacheWriteTokens = usage?.cacheWriteTokens ?? 0;
  const reasoningTokens = usage?.reasoningTokens ?? 0;
  const totalTokens =
    usage?.totalTokens ??
    (inputTokens > 0 || outputTokens > 0 ? inputTokens + outputTokens : 0);

  return {
    spanId: payload.spanId,
    traceId: payload.traceId,
    parentSpanId: payload.parentSpanId ?? null,
    sessionId: input.sessionId,
    rootSessionId: payload.rootSessionId,
    runId: input.runId ?? null,
    turnId: input.turnId ?? null,
    stepId: input.stepId ?? null,
    stepSeq: input.stepSeq ?? null,
    kind: payload.kind,
    name: payload.name,
    actionCategory: payload.actionCategory ?? null,
    status: payload.status,
    entityKind: payload.entityKind ?? null,
    entityId: payload.entityId ?? null,
    startedAt: Math.round(payload.startedAt),
    endedAt: Math.round(payload.endedAt),
    durationMs: Math.max(0, Math.round(payload.durationMs)),
    ttftMs:
      payload.ttftMs === undefined
        ? null
        : Math.max(0, Math.round(payload.ttftMs)),
    tpotMs: payload.tpotMs ?? null,
    waitMs: Math.max(0, Math.round(payload.waitMs ?? 0)),
    providerId: payload.providerId ?? null,
    modelId: payload.modelId ?? null,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens,
    totalTokens,
    contextTokens: payload.contextTokens ?? null,
    requestDigest: payload.requestDigest ?? null,
    requestSummary: payload.requestSummary ?? null,
    attrs: payload.attrs ?? null,
    inputBytes: payload.inputBytes ?? null,
    outputBytes: payload.outputBytes ?? null,
    summary: truncateText(payload.summary, MAX_SUMMARY_CHARS),
    errorCode: payload.errorCode ?? null,
    errorText: truncateText(payload.errorText, MAX_ERROR_CHARS),
    eventSeq: input.eventSeq,
    refEventSeq: payload.refEventSeq ?? null,
  };
}

/** Map one SQLite `trace_span` row into the wire `TraceSpanRecord`. */
export function rowToTraceSpanRecord(row: TraceSpanModel): TraceSpanRecord {
  return {
    spanId: row.spanId,
    traceId: row.traceId,
    parentSpanId: row.parentSpanId,
    sessionId: row.sessionId,
    rootSessionId: row.rootSessionId,
    ...(row.runId === null ? {} : { runId: row.runId }),
    ...(row.turnId === null ? {} : { turnId: row.turnId }),
    ...(row.stepId === null ? {} : { stepId: row.stepId }),
    ...(row.stepSeq === null ? {} : { stepSeq: row.stepSeq }),
    kind: row.kind,
    name: row.name,
    ...(row.actionCategory === null
      ? {}
      : { actionCategory: row.actionCategory as ActionCategory }),
    status: row.status as TraceSpanStatus,
    ...(row.entityKind === null ? {} : { entityKind: row.entityKind }),
    ...(row.entityId === null ? {} : { entityId: row.entityId }),
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    durationMs: row.durationMs,
    ...(row.ttftMs === null ? {} : { ttftMs: row.ttftMs }),
    ...(row.tpotMs === null ? {} : { tpotMs: row.tpotMs }),
    waitMs: row.waitMs,
    ...(row.providerId === null ? {} : { providerId: row.providerId }),
    ...(row.modelId === null ? {} : { modelId: row.modelId }),
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cacheReadTokens: row.cacheReadTokens,
    cacheWriteTokens: row.cacheWriteTokens,
    reasoningTokens: row.reasoningTokens,
    totalTokens: row.totalTokens,
    ...(row.contextTokens === null ? {} : { contextTokens: row.contextTokens }),
    ...(row.requestDigest === null ? {} : { requestDigest: row.requestDigest }),
    ...(row.requestSummary === null
      ? {}
      : { requestSummary: row.requestSummary }),
    ...(row.attrs === null ? {} : { attrs: row.attrs }),
    ...(row.inputBytes === null ? {} : { inputBytes: row.inputBytes }),
    ...(row.outputBytes === null ? {} : { outputBytes: row.outputBytes }),
    ...(row.summary === null ? {} : { summary: row.summary }),
    ...(row.errorCode === null ? {} : { errorCode: row.errorCode }),
    ...(row.errorText === null ? {} : { errorText: row.errorText }),
    eventSeq: row.eventSeq,
    ...(row.refEventSeq === null ? {} : { refEventSeq: row.refEventSeq }),
  };
}

function isTraceSpanPayload(value: unknown): value is TraceSpanEventPayload {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.spanId === "string" &&
    typeof candidate.traceId === "string" &&
    typeof candidate.rootSessionId === "string" &&
    typeof candidate.kind === "string" &&
    typeof candidate.name === "string" &&
    typeof candidate.status === "string" &&
    typeof candidate.startedAt === "number" &&
    typeof candidate.endedAt === "number"
  );
}

/** Insert or replace one `trace_span` row inside an open transaction. */
export async function upsertTraceSpanRowIn(
  tx: Transaction,
  row: TraceSpanInsertModel
): Promise<void> {
  await tx
    .insert(trace_span_table)
    .values(row)
    .onConflictDoUpdate({
      target: [trace_span_table.sessionId, trace_span_table.spanId],
      set: {
        parentSpanId: row.parentSpanId,
        rootSessionId: row.rootSessionId,
        runId: row.runId,
        turnId: row.turnId,
        stepId: row.stepId,
        stepSeq: row.stepSeq,
        kind: row.kind,
        name: row.name,
        actionCategory: row.actionCategory,
        status: row.status,
        entityKind: row.entityKind,
        entityId: row.entityId,
        startedAt: row.startedAt,
        endedAt: row.endedAt,
        durationMs: row.durationMs,
        ttftMs: row.ttftMs,
        tpotMs: row.tpotMs,
        waitMs: row.waitMs,
        providerId: row.providerId,
        modelId: row.modelId,
        inputTokens: row.inputTokens,
        outputTokens: row.outputTokens,
        cacheReadTokens: row.cacheReadTokens,
        cacheWriteTokens: row.cacheWriteTokens,
        reasoningTokens: row.reasoningTokens,
        totalTokens: row.totalTokens,
        contextTokens: row.contextTokens,
        requestDigest: row.requestDigest,
        requestSummary: row.requestSummary,
        attrs: row.attrs,
        inputBytes: row.inputBytes,
        outputBytes: row.outputBytes,
        summary: row.summary,
        errorCode: row.errorCode,
        errorText: row.errorText,
        eventSeq: row.eventSeq,
        refEventSeq: row.refEventSeq,
      },
    });
}

/**
 * Rebuild SQLite `trace_span` rows for one session from its Session Event Log.
 *
 * Also synthesizes spans for any legacy `approval.judge` events that predate
 * `trace.span` so audit records remain visible in Trace View.
 */
export async function rebuildTraceSpansFromEvents(
  db: Database,
  sessionId: string,
  events: readonly SessionEventRecord[]
): Promise<number> {
  const bySpanId = new Map<string, TraceSpanInsertModel>();
  const coveredJudgeCalls = new Set<string>();

  for (const event of events) {
    if (event.type !== "trace.span" || !isTraceSpanPayload(event.payload)) {
      continue;
    }
    const row = toTraceSpanInsertRow({
      sessionId,
      eventSeq: event.seq,
      runId: event.runId ?? null,
      turnId: event.turnId ?? null,
      stepId: event.stepId ?? null,
      stepSeq: event.stepSeq ?? null,
      payload: event.payload,
    });
    bySpanId.set(row.spanId, row);
    if (row.kind === "approval.judge" && row.entityId) {
      coveredJudgeCalls.add(row.entityId);
    }
  }

  for (const event of events) {
    if (event.type !== "approval.judge") {
      continue;
    }
    const payload = event.payload as ApprovalJudgeEventPayload | undefined;
    if (!payload?.callId || coveredJudgeCalls.has(payload.callId)) {
      continue;
    }
    const spanId = generateSpanId();
    bySpanId.set(
      spanId,
      toTraceSpanInsertRow({
        sessionId,
        eventSeq: event.seq,
        runId: event.runId ?? null,
        turnId: event.turnId ?? null,
        stepId: event.stepId ?? null,
        payload: {
          traceId: generateTraceId(),
          spanId,
          parentSpanId: null,
          rootSessionId: sessionId,
          kind: "approval.judge",
          name: payload.toolName,
          status: payload.decision === "deny" ? "denied" : "done",
          entityKind: "tool_call",
          entityId: payload.callId,
          startedAt: event.at,
          endedAt: event.at,
          durationMs: 0,
          ...(payload.model?.providerId
            ? { providerId: payload.model.providerId }
            : {}),
          ...(payload.model?.modelId ? { modelId: payload.model.modelId } : {}),
          ...(payload.usage ? { usage: payload.usage } : {}),
          ...(payload.reason ? { summary: payload.reason } : {}),
          attrs: {
            decision: payload.decision,
            ...(payload.escalation ? { escalation: payload.escalation } : {}),
          },
        },
      })
    );
  }

  const rows = [...bySpanId.values()];
  await db.transaction(async (tx) => {
    await tx
      .delete(trace_span_table)
      .where(eq(trace_span_table.sessionId, sessionId));
    if (rows.length > 0) {
      await tx.insert(trace_span_table).values(rows);
    }
  });

  return rows.length;
}

export type TraceSpanStoreOptions = {
  readonly events: SessionEventLog;
  readonly locks: SessionLocks;
};

/** Input for recording one settled Trace Span to the event log and SQLite index. */
export type RecordTraceSpanInput = {
  readonly sessionId: string;
  readonly payload: TraceSpanEventPayload;
  readonly runId?: string | null;
  readonly turnId?: string | null;
  readonly stepId?: string | null;
  readonly stepSeq?: number | null;
  readonly at?: number;
};

/** Owns persistence and derived SQLite reads for `trace_span`. */
export class TraceSpanStore {
  readonly #db: Database;
  readonly #events: SessionEventLog;
  readonly #locks: SessionLocks;

  constructor(db: Database, options: TraceSpanStoreOptions) {
    this.#db = db;
    this.#events = options.events;
    this.#locks = options.locks;
  }

  /**
   * Append one `trace.span` fact to the Session Event Log and index it in SQLite.
   *
   * Two-phase durability matches `StepStore`: the event log lands first so a
   * crash leaves a fact rebuildable on recovery, never an unbacked index row.
   */
  async recordSpan(input: RecordTraceSpanInput): Promise<number> {
    return await this.#locks.run(input.sessionId, async () => {
      const eventSeq = await this.#events.append({
        sessionId: input.sessionId,
        event: {
          type: "trace.span",
          at: input.at ?? input.payload.endedAt,
          runId: input.runId ?? null,
          turnId: input.turnId ?? null,
          stepId: input.stepId ?? null,
          stepSeq: input.stepSeq ?? null,
          payload: input.payload,
        },
      });

      const row = toTraceSpanInsertRow({
        sessionId: input.sessionId,
        eventSeq,
        runId: input.runId ?? null,
        turnId: input.turnId ?? null,
        stepId: input.stepId ?? null,
        stepSeq: input.stepSeq ?? null,
        payload: input.payload,
      });

      await this.#db.transaction(async (tx) => {
        await upsertTraceSpanRowIn(tx, row);
      });

      return eventSeq;
    });
  }

  /** Rebuild SQLite `trace_span` rows for one session from its event log. */
  async rebuild(sessionId: string): Promise<number> {
    const events = await this.#events.readSession(sessionId);
    return await rebuildTraceSpansFromEvents(this.#db, sessionId, events);
  }

  /**
   * Read spans for one session, optionally including its subagent subtree and
   * inherited pre-fork ancestor turns.
   */
  async listSpansForSession(input: {
    readonly sessionId: string;
    readonly includeSubagents: boolean;
    readonly subtreeSessionIds?: readonly string[];
    readonly ancestorSegments?: readonly {
      readonly sessionId: string;
      readonly turnIds: readonly string[];
    }[];
  }): Promise<TraceSpanRecord[]> {
    const ownRows = input.includeSubagents
      ? await this.#db
          .select()
          .from(trace_span_table)
          .where(
            input.subtreeSessionIds !== undefined &&
              input.subtreeSessionIds.length > 0
              ? or(
                  eq(trace_span_table.rootSessionId, input.sessionId),
                  inArray(trace_span_table.sessionId, [
                    ...input.subtreeSessionIds,
                  ])
                )
              : or(
                  eq(trace_span_table.rootSessionId, input.sessionId),
                  eq(trace_span_table.sessionId, input.sessionId)
                )
          )
          .orderBy(asc(trace_span_table.startedAt), asc(trace_span_table.id))
      : await this.#db
          .select()
          .from(trace_span_table)
          .where(eq(trace_span_table.sessionId, input.sessionId))
          .orderBy(asc(trace_span_table.startedAt), asc(trace_span_table.id));

    const results: TraceSpanRecord[] = [];
    const seen = new Set<string>();

    // Inherited Fork ancestor spans come strictly from pre-fork turns.
    for (const segment of input.ancestorSegments ?? []) {
      if (
        segment.sessionId === input.sessionId ||
        segment.turnIds.length === 0
      ) {
        continue;
      }
      const ancestorRows = await this.#db
        .select()
        .from(trace_span_table)
        .where(
          and(
            eq(trace_span_table.sessionId, segment.sessionId),
            inArray(trace_span_table.turnId, [...segment.turnIds])
          )
        )
        .orderBy(asc(trace_span_table.startedAt), asc(trace_span_table.id));
      for (const row of ancestorRows) {
        const key = `${row.sessionId}\0${row.spanId}`;
        if (!seen.has(key)) {
          seen.add(key);
          results.push(rowToTraceSpanRecord(row));
        }
      }
    }

    for (const row of ownRows) {
      const key = `${row.sessionId}\0${row.spanId}`;
      if (!seen.has(key)) {
        seen.add(key);
        results.push(rowToTraceSpanRecord(row));
      }
    }

    results.sort(
      (a, b) => a.startedAt - b.startedAt || a.eventSeq - b.eventSeq
    );
    return results;
  }

  /** Find one span by `spanId` inside a session's own or inherited scope. */
  async findSpan(input: {
    readonly sessionId: string;
    readonly spanId: string;
    readonly allowedSessionIds: readonly string[];
  }): Promise<TraceSpanRecord | null> {
    if (input.allowedSessionIds.length === 0) {
      return null;
    }
    const [row] = await this.#db
      .select()
      .from(trace_span_table)
      .where(
        and(
          eq(trace_span_table.spanId, input.spanId),
          inArray(trace_span_table.sessionId, [...input.allowedSessionIds])
        )
      )
      .limit(1);

    return row === undefined ? null : rowToTraceSpanRecord(row);
  }
}
