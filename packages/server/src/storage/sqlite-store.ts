import type { AgentToolSet } from "@workspace/agent";
import {
  DEFAULT_BOT_ID,
  isSystemStepSource,
  reduceSessionEvents,
  reduceStepSnapshots,
  SESSION_EVENT_VERSION,
  STEP_EVENT_LIMIT,
  summarizeSteps,
  summarizeTurn,
  TIMER_INBOX_KIND,
} from "@workspace/agent-client";
import type {
  ActionPayload,
  AgentSteeringStep,
  AgentStep,
  AgentTurn,
  AgentUserTurn,
  ApprovalPolicy,
  DeliverAt,
  EnqueueInboxInput,
  InboxItem,
  InboxPayload,
  RebuiltTurn,
  RunOutcome,
  RunResume,
  RunTrigger,
  SessionEventInput,
  SessionEventRecord,
  StepSource,
} from "@workspace/agent-client";
import {
  composeTimerTurn,
  hydrateTurn,
  InboxItemNotFoundError,
  nextOccurrence,
  TIMER_LIMIT_PER_SESSION,
  TimerError,
  toTurnRow,
  turnDetailOf,
} from "@workspace/agent/store";
import type {
  AgentStore,
  FiredTimer,
  OpenRun,
  RecordedStep,
  RecurrenceRule,
  SessionEndStatus,
  StepWrite,
  StreamActivityOption,
  Timer,
  TimerCounts,
  TimerInsert,
  OutboxRecordInput,
  OutboxRecorder,
  TimerStore,
  TurnRecord,
  TurnSummaryEntry,
  TurnWrite,
} from "@workspace/agent/store";
import {
  inbox_item_table,
  outbox_item_table,
  session_event_table,
  session_table,
  timer_table,
  turn_table,
} from "@workspace/db";
import type {
  Database,
  InboxItemModel,
  SessionInsertModel,
  SessionModel,
  TimerModel,
  TurnModel,
} from "@workspace/db";
import { logger } from "@workspace/shared/logger";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  max,
  or,
  sql,
} from "drizzle-orm";

import type { OutboxCandidate } from "../outbox/types";
import { parseSessionCursor } from "./session-cursor";

/** 会话列表一页的默认条数。翻页的路由和 store 用同一个数。 */
export const DEFAULT_SESSION_PAGE_SIZE = 20;

/** The default number of steps one page of a step chain holds. */
export const DEFAULT_TURN_STEP_PAGE_SIZE = 50;

/** The default number of events one page of the timeline holds. */
export const DEFAULT_SESSION_EVENT_PAGE_SIZE = 200;

/** drizzle 事务回调拿到的句柄；批量写 step 的辅助函数需要它。 */
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * Append one fact to a session's record and return its `seq`.
 *
 * `seq` is allocated inside the caller's transaction with `MAX(seq) + 1`; the
 * unique index on `(session_id, seq)` is what makes a second writer fail at
 * once instead of reusing a number.
 */
async function appendEventIn(
  handle: Transaction,
  sessionId: string,
  input: SessionEventInput
): Promise<number> {
  const [head] = await handle
    .select({ last: max(session_event_table.seq) })
    .from(session_event_table)
    .where(eq(session_event_table.sessionId, sessionId));
  const seq = (head?.last ?? 0) + 1;

  await handle.insert(session_event_table).values({
    sessionId,
    seq,
    type: input.type,
    v: input.v ?? SESSION_EVENT_VERSION,
    at: new Date(input.at),
    turnId: input.turnId ?? null,
    stepId: input.stepId ?? null,
    runId: input.runId ?? null,
    stepSeq: input.stepSeq ?? null,
    payload: input.payload,
  });

  return seq;
}

/**
 * Refuse a step that already has too many events.
 *
 * A step is settled once and updated by a named few events. A count above the
 * limit means a new writer grew beside the journal, and the record would grow
 * per delta. The write fails instead of hiding that.
 */
async function assertStepEventRoom(
  handle: Transaction,
  sessionId: string,
  stepId: string
): Promise<void> {
  const [head] = await handle
    .select({ total: count() })
    .from(session_event_table)
    .where(
      and(
        eq(session_event_table.sessionId, sessionId),
        eq(session_event_table.stepId, stepId),
        eq(session_event_table.type, "step.settle")
      )
    );

  const total = head?.total ?? 0;
  if (total >= STEP_EVENT_LIMIT) {
    throw new Error(
      `step ${stepId} already has ${total} step.settle events; the write path has a new writer`
    );
  }
}

/**
 * The position a step already holds in its turn, if any.
 *
 * A step keeps its place across rewrites: an approval answer or a later fact
 * updates the same step, and the reader must not see it move.
 */
async function lastStepSeqIn(
  handle: Transaction,
  sessionId: string,
  turnId: string,
  stepId: string
): Promise<number | null> {
  const [row] = await handle
    .select({ stepSeq: session_event_table.stepSeq })
    .from(session_event_table)
    .where(
      and(
        eq(session_event_table.sessionId, sessionId),
        eq(session_event_table.turnId, turnId),
        eq(session_event_table.stepId, stepId),
        eq(session_event_table.type, "step.settle")
      )
    )
    .orderBy(desc(session_event_table.seq))
    .limit(1);

  return row?.stepSeq ?? null;
}

/** The next free position in one turn: steps only append. */
async function nextStepSeqIn(
  handle: Transaction,
  sessionId: string,
  turnId: string
): Promise<number> {
  const [row] = await handle
    .select({ lastSeq: max(session_event_table.stepSeq) })
    .from(session_event_table)
    .where(
      and(
        eq(session_event_table.sessionId, sessionId),
        eq(session_event_table.turnId, turnId),
        eq(session_event_table.type, "step.settle")
      )
    );

  return (row?.lastSeq ?? -1) + 1;
}

/**
 * The position one step write lands on.
 *
 * A step that already has a position keeps it; a step that has none appends.
 * The turn's content index is not the authority: a steering step can enter the
 * content in the middle, and the index of a later step then repeats a position
 * that an event already holds.
 */
async function stepSeqForIn(
  handle: Transaction,
  sessionId: string,
  turnId: string,
  stepId: string
): Promise<number> {
  return (
    (await lastStepSeqIn(handle, sessionId, turnId, stepId)) ??
    (await nextStepSeqIn(handle, sessionId, turnId))
  );
}

/** Write the `step.settle` fact of every step of a turn. */
async function appendTurnStepsIn(
  handle: Transaction,
  turn: TurnWrite
): Promise<void> {
  for (const step of turn.content.content) {
    await assertStepEventRoom(handle, turn.sessionId, step.id);
    await appendEventIn(handle, turn.sessionId, {
      type: "step.settle",
      at: step.createdAt,
      turnId: turn.id,
      stepId: step.id,
      runId: turn.runId ?? null,
      stepSeq: await stepSeqForIn(handle, turn.sessionId, turn.id, step.id),
      payload: { step },
    });
  }
}

/** The `turn.begin` fact of a turn, taken from its write. */
async function appendTurnBeginIn(
  handle: Transaction,
  turn: TurnWrite
): Promise<void> {
  await appendEventIn(handle, turn.sessionId, {
    type: "turn.begin",
    at: turn.createdAt.getTime(),
    turnId: turn.id,
    runId: turn.runId ?? null,
    payload: {
      type: turn.type,
      parentId: turn.parentId ?? null,
      createdAt: turn.createdAt.getTime(),
      metadata: turn.metadata ?? {},
    },
  });
}

/**
 * Append `turn.settle` unless the last settlement of this turn is the same fact.
 *
 * The closing path writes the terminal header early, for crash safety, and then
 * writes the changed turns again to sync their steps. Both calls carry the same
 * ending, and the record must hold it once: a repeated settlement is the same
 * fact, not a new one.
 */
async function appendTurnSettleOnceIn(
  handle: Transaction,
  input: {
    sessionId: string;
    turnId: string;
    content: AgentTurn;
    at: number;
    runId?: string | null;
  }
): Promise<void> {
  const payload = turnSettlePayload(input.content);
  const [last] = await handle
    .select({ payload: session_event_table.payload })
    .from(session_event_table)
    .where(
      and(
        eq(session_event_table.sessionId, input.sessionId),
        eq(session_event_table.turnId, input.turnId),
        eq(session_event_table.type, "turn.settle")
      )
    )
    .orderBy(desc(session_event_table.seq))
    .limit(1);

  if (last && JSON.stringify(last.payload) === JSON.stringify(payload)) {
    return;
  }

  await appendEventIn(handle, input.sessionId, {
    type: "turn.settle",
    at: input.at,
    turnId: input.turnId,
    runId: input.runId ?? null,
    payload,
  });
}

/** The header facts of a settled turn. */
function turnSettlePayload(content: AgentTurn) {
  return {
    status: content.status,
    ...(content.completedAt === undefined
      ? {}
      : { completedAt: content.completedAt }),
    ...(content.usage === undefined ? {} : { usage: content.usage }),
    ...(content.performance === undefined
      ? {}
      : { performance: content.performance }),
    ...(content.finishReason === undefined
      ? {}
      : { finishReason: content.finishReason }),
    ...(content.rawFinishReason === undefined
      ? {}
      : { rawFinishReason: content.rawFinishReason }),
    ...(content.providerMetadata === undefined
      ? {}
      : { providerMetadata: content.providerMetadata }),
    ...(content.status === "error" ? { error: content.error } : {}),
    ...(content.status === "aborted" && content.abortReason !== undefined
      ? { abortReason: content.abortReason }
      : {}),
  };
}

/**
 * Recompute one turn's summary from its own events.
 *
 * The read model must never drift from the record, so the summary is reduced
 * from the `step.settle` chain, not from the object that was just written.
 */
async function recomputeTurnSummaryIn(
  handle: Transaction,
  sessionId: string,
  turnId: string
): Promise<void> {
  const [row] = await handle
    .select({ type: turn_table.type })
    .from(turn_table)
    .where(
      and(eq(turn_table.sessionId, sessionId), eq(turn_table.turnId, turnId))
    );
  if (!row) {
    return;
  }

  const events = await handle
    .select()
    .from(session_event_table)
    .where(
      and(
        eq(session_event_table.sessionId, sessionId),
        eq(session_event_table.turnId, turnId),
        eq(session_event_table.type, "step.settle")
      )
    )
    .orderBy(asc(session_event_table.seq));

  const steps = reduceStepSnapshots(
    events.map((event) => toSessionEventRecord(event))
  ).map((entry) => entry.step);

  await handle
    .update(turn_table)
    .set({ summary: summarizeSteps(steps) })
    .where(
      and(eq(turn_table.sessionId, sessionId), eq(turn_table.turnId, turnId))
    );
}

/**
 * The run that wrote a step's last snapshot.
 *
 * An approval answer rewrites a step that an earlier run produced; the step
 * keeps that run, so a reader watching a newer run still sees it.
 */
async function lastRunIdOfStep(
  handle: Transaction,
  sessionId: string,
  stepId: string
): Promise<string | null> {
  const [row] = await handle
    .select({ runId: session_event_table.runId })
    .from(session_event_table)
    .where(
      and(
        eq(session_event_table.sessionId, sessionId),
        eq(session_event_table.stepId, stepId),
        eq(session_event_table.type, "step.settle")
      )
    )
    .orderBy(desc(session_event_table.seq))
    .limit(1);

  return row?.runId ?? null;
}

/** One turn of a branch, and the session that owns it. */
type BranchEntry = {
  sessionId: string;
  turn: TurnModel;
};

/** The turn a settled compaction step kept, when its payload holds one. */
function retainedFromCompaction(payload: unknown): string | undefined {
  const step = (payload as { step?: AgentStep<AgentToolSet> } | null)?.step;
  if (step?.type !== "compaction") {
    return undefined;
  }
  for (const part of step.content) {
    if (part.type === "compaction" && part.record?.retainedFromTurnId) {
      return part.record.retainedFromTurnId;
    }
  }
  return undefined;
}

/** Read the step chain of a set of turns, reduced to the last snapshot per step. */
async function readStepChains(
  handle: Pick<Transaction, "select">,
  sessionId: string,
  turnIds: readonly string[]
): Promise<Map<string, RecordedStep[]>> {
  const result = new Map<string, RecordedStep[]>();
  if (turnIds.length === 0) {
    return result;
  }

  const events = await handle
    .select()
    .from(session_event_table)
    .where(
      and(
        eq(session_event_table.sessionId, sessionId),
        eq(session_event_table.type, "step.settle"),
        inArray(session_event_table.turnId, [...turnIds])
      )
    )
    .orderBy(asc(session_event_table.turnId), asc(session_event_table.seq));

  const byTurn = new Map<string, SessionEventRecord[]>();
  for (const event of events) {
    const { turnId } = event;
    if (!turnId) {
      continue;
    }
    const chain = byTurn.get(turnId) ?? [];
    byTurn.set(turnId, chain);
    chain.push(toSessionEventRecord(event));
  }

  for (const [turnId, chain] of byTurn) {
    result.set(turnId, reduceStepSnapshots(chain));
  }

  return result;
}

/** Map one stored row to the protocol record. */
function toSessionEventRecord(row: {
  id: number;
  sessionId: string;
  seq: number;
  type: string;
  v: number;
  at: Date;
  turnId: string | null;
  stepId: string | null;
  runId: string | null;
  stepSeq: number | null;
  payload: unknown;
}): SessionEventRecord {
  return {
    id: row.id,
    sessionId: row.sessionId,
    seq: row.seq,
    type: row.type,
    v: row.v,
    at: row.at.getTime(),
    ...(row.turnId === null ? {} : { turnId: row.turnId }),
    ...(row.stepId === null ? {} : { stepId: row.stepId }),
    ...(row.runId === null ? {} : { runId: row.runId }),
    ...(row.stepSeq === null ? {} : { stepSeq: row.stepSeq }),
    payload: row.payload,
  };
}

/** Map one turn rebuilt from events to the record a reader expects. */
function toTurnRecord(
  turn: RebuiltTurn<AgentToolSet>,
  sessionId: string
): TurnRecord {
  const createdAt = new Date(turn.createdAt);
  return {
    id: turn.id,
    sessionId,
    type: turn.type,
    metadata: turn.metadata,
    parentId: turn.parentId,
    status: turn.content.status,
    detail: turnDetailOf(turn.content),
    runId: turn.runId,
    summary: summarizeTurn(turn.content),
    completedAt:
      turn.content.completedAt === undefined
        ? null
        : new Date(turn.content.completedAt),
    createdAt,
    updatedAt: createdAt,
    content: turn.content,
  };
}

/** 把 turn 设为会话的 branch head；调用方负责事务。 */
async function setHeadIn(
  tx: Transaction,
  sessionId: string,
  turnId: string
): Promise<void> {
  await tx
    .update(session_table)
    .set({ activeHeadId: turnId })
    .where(eq(session_table.id, sessionId));
}

/** turn 行里由内存 turn 推导的可变列。 */
function turnRowPatch(turn: AgentTurn) {
  return {
    status: turn.status,
    detail: turnDetailOf(turn),
    completedAt:
      turn.completedAt === undefined ? null : new Date(turn.completedAt),
    updatedAt: new Date(),
  };
}

/**
 * 把收件箱行映射成 wire 类型。
 *
 * `content` / `payload` 在 schema 里是 `unknown` 的 JSON 列；写入时来自
 * `EnqueueInboxInput`，读取时在这里收窄回会话类型。
 */
function toInboxItem(row: InboxItemModel): InboxItem {
  return {
    seq: row.seq,
    id: row.id,
    sessionId: row.sessionId,
    kind: row.kind,
    dedupeKey: row.dedupeKey,
    deliverAt: row.deliverAt,
    content: row.content as AgentUserTurn,
    payload: row.payload as InboxPayload,
    createdAt: row.createdAt.getTime(),
  };
}

/**
 * 一条待办项内容里带的系统来源。
 *
 * 收件箱行本身已经带着完整回合，来源就在回合的 step 上；用户消息没有来源，
 * 这里返回空对象，不伪造 `"user"`。
 * @param turn - 收件箱行里的回合。
 * @returns 可以展开进 steering step 的来源字段。
 */
function systemSourceOf(turn: AgentUserTurn): { source?: StepSource } {
  const source = turn.content[0]?.source;
  return isSystemStepSource(source) ? { source } : {};
}

/**
 * 把定时器行映射成 wire 类型。
 *
 * `payload` 在 schema 里是 JSON 列；写入时来自 `InboxPayload`，读取时在这里
 * 收窄回会话类型。`dueAt` 存的是时间戳，运行时用毫秒数。
 */
function toTimer(row: TimerModel): Timer {
  return {
    id: row.id,
    sessionId: row.sessionId,
    toolCallId: row.toolCallId,
    note: row.note,
    dueAt: row.dueAt.getTime(),
    // 数据库层不依赖 agent 的规则类型，只存 JSON；在这里收敛回规则。
    recurrence: (row.recurrence as RecurrenceRule | null) ?? null,
    payload: row.payload as InboxPayload,
    createdAt: row.createdAt.getTime(),
  };
}

/**
 * 写一条 turn 行和它的全部 step。
 *
 * 冲突时只更新可变列：`parentId` 和 `createdAt` 保持这条 turn 原来的 branch
 * 位置。两条写入路径（单条与批量领取）共用它，免得列集各写一遍。
 */
/** Write the turn row that is the result of this turn's write. */
async function upsertTurnRow(
  handle: Transaction,
  turn: TurnWrite
): Promise<void> {
  const row = toTurnRow(turn);
  await handle
    .insert(turn_table)
    .values(row)
    .onConflictDoUpdate({
      target: [turn_table.sessionId, turn_table.turnId],
      set: {
        type: row.type,
        metadata: row.metadata,
        status: row.status,
        detail: row.detail,
        runId: row.runId,
        completedAt: row.completedAt,
        updatedAt: row.updatedAt,
      },
    });
}

/**
 * Write one whole turn: its row, its `turn.begin` when it is new, its step
 * chain, and its settlement.
 *
 * The row and the facts share one transaction, so a reader never sees a row
 * that its record does not explain. A regenerate writes the new step snapshots
 * beside the old ones; the reducer keeps the newest.
 */
async function writeWholeTurnIn(
  handle: Transaction,
  turn: TurnWrite,
  options: { begin?: boolean } = {}
): Promise<void> {
  const [existing] = await handle
    .select({ turnId: turn_table.turnId })
    .from(turn_table)
    .where(
      and(
        eq(turn_table.sessionId, turn.sessionId),
        eq(turn_table.turnId, turn.id)
      )
    )
    .limit(1);

  await upsertTurnRow(handle, turn);
  if (!existing || options.begin) {
    await appendTurnBeginIn(handle, turn);
  }
  await appendTurnStepsIn(handle, turn);
  await appendTurnSettleOnceIn(handle, {
    sessionId: turn.sessionId,
    turnId: turn.id,
    content: turn.content,
    at: turn.content.completedAt ?? turn.content.createdAt,
    runId: turn.runId ?? null,
  });
  await recomputeTurnSummaryIn(handle, turn.sessionId, turn.id);
}

/** 能执行 delete 的句柄：`db` 和事务句柄都满足它。 */
type Deleter = Pick<Transaction, "delete">;

/** 能执行 select 的句柄：`db` 和事务句柄都满足它。 */
type Selector = Pick<Transaction, "select">;

/**
 * 一个会话派生出的全部子会话 id，含它自己。
 *
 * 子会话不可见、只能由父找回；父删了它就是孤儿，所以跟着一起删。深度用 `seen`
 * 挡住环——正常数据里没有环，但一行坏数据不该让删除转不出来。
 */
async function collectSessionSubtree(
  handle: Selector,
  rootId: string
): Promise<string[]> {
  const ids = [rootId];
  const seen = new Set(ids);
  let frontier = [rootId];

  while (frontier.length > 0) {
    const children = await handle
      .select({ id: session_table.id })
      .from(session_table)
      .where(inArray(session_table.parentSessionId, frontier));

    frontier = children.map((child) => child.id).filter((id) => !seen.has(id));

    for (const id of frontier) {
      seen.add(id);
      ids.push(id);
    }
  }

  return ids;
}

/**
 * 删除会话里的收件箱行；`ids` 省略时删除全部。
 *
 * 返回被删的行。领取路径（`saveClaimedTurns` / `applySteeringSteps`）靠返回的
 * 行判断待办项是否还没被领走：取消或并发领走的行不在其中。
 */
async function deleteInboxRows(
  handle: Deleter,
  sessionId: string,
  ids?: readonly string[]
): Promise<InboxItemModel[]> {
  // 空集合不能退化成“删除全部”。
  if (ids?.length === 0) {
    return [];
  }

  const conditions = [eq(inbox_item_table.sessionId, sessionId)];
  if (ids) {
    conditions.push(inArray(inbox_item_table.id, [...ids]));
  }

  return await handle
    .delete(inbox_item_table)
    .where(and(...conditions))
    .returning();
}

export class SQLiteStore implements AgentStore, OutboxRecorder, TimerStore {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async listSessions({
    cursor,
    limit,
    direction,
    kind,
    projectId,
    botId,
  }: {
    cursor?: string;
    limit?: number;
    direction?: "asc" | "desc";
    kind: SessionModel["kind"];
    projectId?: string;
    botId?: string;
  }): Promise<SessionModel[]> {
    const isDesc = direction === "desc";
    const keyset =
      cursor === undefined ? undefined : parseSessionCursor(cursor);
    // kind 是常驻条件，游标是附加的：少了 kind，子 agent 的行会挤进分页结果，
    // 翻页时把子 agent 也一起带出来。已删会话同样常驻排除：它是「不存在」，
    // 不是列表上的一个状态。
    const conditions = [
      eq(session_table.kind, kind),
      isNull(session_table.deletedAt),
      ...(projectId ? [eq(session_table.projectId, projectId)] : []),
      ...(botId ? [eq(session_table.botId, botId)] : []),
      ...(keyset
        ? [
            // 两列的 keyset：先比 updatedAt，相等的那一批再按 id 继续往下切。
            or(
              isDesc
                ? lt(session_table.updatedAt, keyset.updatedAt)
                : gt(session_table.updatedAt, keyset.updatedAt),
              and(
                eq(session_table.updatedAt, keyset.updatedAt),
                isDesc
                  ? lt(session_table.id, keyset.id)
                  : gt(session_table.id, keyset.id)
              )
            ),
          ]
        : []),
    ];

    const sessions = await this.#db
      .select()
      .from(session_table)
      .where(and(...conditions))
      .orderBy(
        isDesc ? desc(session_table.updatedAt) : asc(session_table.updatedAt),
        isDesc ? desc(session_table.id) : asc(session_table.id)
      )
      .limit(limit ?? DEFAULT_SESSION_PAGE_SIZE);

    return sessions;
  }

  async findSessionByParentToolCall({
    parentSessionId,
    toolCallId,
  }: {
    parentSessionId: string;
    toolCallId: string;
  }): Promise<SessionModel | null> {
    const [session] = await this.#db
      .select()
      .from(session_table)
      .where(
        and(
          eq(session_table.parentSessionId, parentSessionId),
          eq(session_table.parentToolCallId, toolCallId)
        )
      )
      .limit(1);

    return session ?? null;
  }

  async findSessionBySubagentName({
    parentSessionId,
    name,
  }: {
    parentSessionId: string;
    name: string;
  }): Promise<SessionModel | null> {
    const [session] = await this.#db
      .select()
      .from(session_table)
      .where(
        and(
          eq(session_table.parentSessionId, parentSessionId),
          eq(session_table.subagentName, name)
        )
      )
      .limit(1);

    return session ?? null;
  }

  async listChildSessions(parentSessionId: string): Promise<SessionModel[]> {
    const sessions = await this.#db
      .select()
      .from(session_table)
      .where(eq(session_table.parentSessionId, parentSessionId));

    return sessions;
  }

  /** 启动恢复用：所有还挂着流标记的会话（含子 agent）。 */
  async listInterruptedSessions(): Promise<SessionModel[]> {
    return await this.#db
      .select()
      .from(session_table)
      .where(isNotNull(session_table.activeStreamId));
  }

  /**
   * Startup recovery: the sessions that may still hold an answer nobody has run.
   *
   * Both conditions are facts of the row: no stream marker, and a status of
   * `wait_review` — or an `error` that a run wrote while the head turn kept the
   * answer. Whether the head turn really holds one is a fact of the turn, so this
   * layer only takes the candidates.
   */
  async listSessionsHoldingAnAnswer(): Promise<SessionModel[]> {
    return await this.#db
      .select()
      .from(session_table)
      .where(
        and(
          inArray(session_table.status, ["wait_review", "error"]),
          isNull(session_table.activeStreamId),
          isNull(session_table.deletedAt)
        )
      );
  }

  async saveSession(session: SessionInsertModel): Promise<boolean> {
    const result = await this.#db.insert(session_table).values({
      ...session,
      botId: session.botId ?? DEFAULT_BOT_ID,
    });
    return result.rowsAffected > 0;
  }

  /** Return all non-deleted sessions (main and subagent) belonging to a Bot. */
  async listSessionsByBotId(botId: string): Promise<SessionModel[]> {
    return await this.#db
      .select()
      .from(session_table)
      .where(
        and(eq(session_table.botId, botId), isNull(session_table.deletedAt))
      );
  }

  async getSessionById(sessionId: string): Promise<SessionModel | null> {
    const [session] = await this.#db
      .select()
      .from(session_table)
      .where(
        and(eq(session_table.id, sessionId), isNull(session_table.deletedAt))
      )
      .limit(1);
    if (!session) {
      return null;
    }

    return session;
  }

  async findSessionRow(sessionId: string): Promise<SessionModel | null> {
    const [session] = await this.#db
      .select()
      .from(session_table)
      .where(eq(session_table.id, sessionId))
      .limit(1);

    return session ?? null;
  }

  async setLastPayload(
    sessionId: string,
    payload: InboxPayload
  ): Promise<number> {
    const result = await this.#db
      .update(session_table)
      .set({ lastPayload: payload })
      .where(
        and(eq(session_table.id, sessionId), isNull(session_table.deletedAt))
      );

    return result.rowsAffected;
  }

  async listSessionSubtreeIds(sessionId: string): Promise<string[]> {
    return await collectSessionSubtree(this.#db, sessionId);
  }

  /**
   * 软删除：写 `deletedAt`，并清掉名下还没发生的事。
   *
   * 先认领再清扫：`UPDATE … WHERE deleted_at IS NULL` 的命中决定这次调用算不算
   * 删成功，两个窗口同时删时只有一边拿到行。清扫按子树的 id 走，父会话派生出的
   * 子会话一起处理。
   */
  async deleteSession(
    sessionId: string,
    deletedAt: Date
  ): Promise<{ removed: boolean; sessionIds: string[] }> {
    return await this.#db.transaction(async (tx) => {
      const sessionIds = await collectSessionSubtree(tx, sessionId);

      const claimed = await tx
        .update(session_table)
        .set({ deletedAt })
        .where(
          and(
            inArray(session_table.id, sessionIds),
            isNull(session_table.deletedAt)
          )
        )
        .returning({ id: session_table.id });

      if (claimed.length === 0) {
        return { removed: false, sessionIds: [] };
      }

      // 只删「将来还会发生的事」：发件项、待办项、定时器。回合与步骤留着——
      // 它们就是回收站要恢复的会话记录（ADR 0022）。
      await tx
        .delete(outbox_item_table)
        .where(inArray(outbox_item_table.sessionId, sessionIds));
      await tx
        .delete(inbox_item_table)
        .where(inArray(inbox_item_table.sessionId, sessionIds));
      await tx
        .delete(timer_table)
        .where(inArray(timer_table.sessionId, sessionIds));

      return { removed: true, sessionIds };
    });
  }

  async updateSessionById(sessionId: string, title: string): Promise<number> {
    const result = await this.#db
      .update(session_table)
      .set({ title })
      .where(
        and(eq(session_table.id, sessionId), isNull(session_table.deletedAt))
      );
    return result.rowsAffected;
  }

  async setSessionApprovalPolicy(
    sessionId: string,
    policy: ApprovalPolicy
  ): Promise<number> {
    const result = await this.#db
      .update(session_table)
      .set({ approvalPolicy: policy })
      .where(
        and(eq(session_table.id, sessionId), isNull(session_table.deletedAt))
      );
    return result.rowsAffected;
  }

  /**
   * The branch as segments, oldest first. One segment is one session's run of
   * turns.
   *
   * A fork keeps no turn rows of its own: its head points into the session it
   * came from. The walk leaves a session where the parent is not one of its
   * rows, and continues in that session's fork parent.
   *
   * `load` reads one session's rows. A reader that needs less than the whole
   * turn asks for less, and the walk stays the same.
   */
  async #walkBranch<T extends { turnId: string; parentId: string | null }>(
    sessionId: string,
    load: (sessionId: string) => Promise<T[]>
  ): Promise<{ sessionId: string; turns: T[] }[]> {
    const session = await this.getSessionById(sessionId);
    if (!session?.activeHeadId) {
      return [];
    }

    const segments: { sessionId: string; turns: T[] }[] = [];
    const visited = new Set<string>();
    let currentSessionId: string | null = sessionId;
    let headTurnId: string = session.activeHeadId;

    while (currentSessionId !== null && !visited.has(currentSessionId)) {
      visited.add(currentSessionId);

      const turns = await load(currentSessionId);
      // A branch parent points at a business turn id, which is unique per
      // session. Deleting each turn as the walk passes it also stops a cycle.
      const byId = new Map(turns.map((turn) => [turn.turnId, turn]));

      const chain: T[] = [];
      let current = byId.get(headTurnId);
      while (current) {
        chain.unshift(current);
        byId.delete(current.turnId);
        current = current.parentId ? byId.get(current.parentId) : undefined;
      }
      if (chain.length > 0) {
        segments.unshift({ sessionId: currentSessionId, turns: chain });
      }

      // A parent this session does not own belongs to the session it forked
      // from. That row is read with no deleted filter on purpose: a soft delete
      // must not cut the history of the sessions that depend on it.
      const nextTurnId =
        chain.length > 0 ? (chain[0]?.parentId ?? null) : headTurnId;
      if (nextTurnId === null) {
        break;
      }
      const owner = await this.findSessionRow(currentSessionId);
      const parentSessionId = owner?.forkedFromSessionId ?? null;
      if (parentSessionId === null) {
        break;
      }
      currentSessionId = parentSessionId;
      headTurnId = nextTurnId;
    }

    return segments;
  }

  async getBranchTurns(
    sessionId: string,
    options?: { activeStreamId?: string; fromTurnId?: string }
  ): Promise<TurnRecord[]> {
    const segments = await this.#walkBranch<TurnModel>(
      sessionId,
      async (ownerSessionId) =>
        await this.#db
          .select()
          .from(turn_table)
          .where(eq(turn_table.sessionId, ownerSessionId))
    );
    const branch: BranchEntry[] = segments.flatMap((segment) =>
      segment.turns.map((turn) => ({ sessionId: segment.sessionId, turn }))
    );
    if (branch.length === 0) {
      return [];
    }

    // Range C: load from the turn a compaction kept, not the whole branch. The
    // projection still decides what the model reads; this only bounds the read.
    const fromIndex =
      options?.fromTurnId === undefined
        ? -1
        : branch.findIndex((entry) => entry.turn.turnId === options.fromTurnId);
    const loaded = fromIndex > 0 ? branch.slice(fromIndex) : branch;

    // Steps are read per session, and a turn id is unique only inside one. Two
    // sessions can hold the same turn id, so the map is keyed by both.
    const stepsBySession = new Map<string, Map<string, RecordedStep[]>>();
    for (const ownerSessionId of new Set(
      loaded.map((entry) => entry.sessionId)
    )) {
      const turnIds = loaded
        .filter((entry) => entry.sessionId === ownerSessionId)
        .map((entry) => entry.turn.turnId);
      stepsBySession.set(
        ownerSessionId,
        await readStepChains(this.#db, ownerSessionId, turnIds)
      );
    }

    return loaded.map((entry) =>
      hydrateTurn(
        entry.turn,
        stepsBySession.get(entry.sessionId)?.get(entry.turn.turnId) ?? [],
        options?.activeStreamId
      )
    );
  }

  async listTurnSteps({
    sessionId,
    turnId,
    afterStepSeq,
    limit,
  }: {
    sessionId: string;
    turnId: string;
    afterStepSeq?: number;
    limit?: number;
  }): Promise<{ steps: AgentStep<AgentToolSet>[]; hasMore: boolean }> {
    const pageSize = limit ?? DEFAULT_TURN_STEP_PAGE_SIZE;
    const conditions = [
      eq(session_event_table.sessionId, sessionId),
      eq(session_event_table.turnId, turnId),
      eq(session_event_table.type, "step.settle"),
      ...(afterStepSeq === undefined
        ? []
        : [gt(session_event_table.stepSeq, afterStepSeq)]),
    ];

    // One row per step position, so a page is a page of steps and not of events.
    const positions = await this.#db
      .selectDistinct({ stepSeq: session_event_table.stepSeq })
      .from(session_event_table)
      .where(and(...conditions))
      .orderBy(asc(session_event_table.stepSeq))
      .limit(pageSize + 1);

    const hasMore = positions.length > pageSize;
    const page = positions.slice(0, pageSize);
    const stepSeqs = page
      .map((position) => position.stepSeq)
      .filter((value): value is number => value !== null);
    if (stepSeqs.length === 0) {
      return { steps: [], hasMore };
    }

    const events = await this.#db
      .select()
      .from(session_event_table)
      .where(
        and(
          eq(session_event_table.sessionId, sessionId),
          eq(session_event_table.turnId, turnId),
          eq(session_event_table.type, "step.settle"),
          inArray(session_event_table.stepSeq, stepSeqs)
        )
      )
      .orderBy(asc(session_event_table.stepSeq), asc(session_event_table.seq));

    return {
      steps: reduceStepSnapshots<AgentToolSet>(
        events.map((event) => toSessionEventRecord(event))
      ).map((entry) => entry.step),
      hasMore,
    };
  }

  async listTurnSummaries(sessionId: string): Promise<TurnSummaryEntry[]> {
    // Range A reads only turn rows: no step, no event, and none of the content
    // or detail a summary does not show.
    const segments = await this.#walkBranch(
      sessionId,
      async (ownerSessionId) =>
        await this.#db
          .select({
            turnId: turn_table.turnId,
            type: turn_table.type,
            parentId: turn_table.parentId,
            status: turn_table.status,
            createdAt: turn_table.createdAt,
            summary: turn_table.summary,
          })
          .from(turn_table)
          .where(eq(turn_table.sessionId, ownerSessionId))
    );

    return segments.flatMap((segment) =>
      segment.turns.map((turn) => ({
        id: turn.turnId,
        type: turn.type,
        parentId: turn.parentId,
        status: turn.status,
        createdAt: turn.createdAt,
        summary: turn.summary,
      }))
    );
  }

  async listSessionEvents({
    sessionId,
    afterSeq,
    limit,
  }: {
    sessionId: string;
    afterSeq?: number;
    limit?: number;
  }): Promise<SessionEventRecord[]> {
    const rows = await this.#db
      .select()
      .from(session_event_table)
      .where(
        and(
          eq(session_event_table.sessionId, sessionId),
          ...(afterSeq === undefined
            ? []
            : [gt(session_event_table.seq, afterSeq)])
        )
      )
      .orderBy(asc(session_event_table.seq))
      .limit(limit ?? DEFAULT_SESSION_EVENT_PAGE_SIZE);

    return rows.map(toSessionEventRecord);
  }

  async appendSessionEvent({
    sessionId,
    event,
  }: {
    sessionId: string;
    event: SessionEventInput;
  }): Promise<number> {
    return await this.#db.transaction(
      async (tx) => await appendEventIn(tx, sessionId, event)
    );
  }

  async appendAction({
    sessionId,
    action,
    at,
    turnId,
    stepId,
    runId,
  }: {
    sessionId: string;
    action: ActionPayload;
    at: number;
    turnId?: string;
    stepId?: string;
    runId?: string;
  }): Promise<number> {
    return await this.#db.transaction(
      async (tx) =>
        await appendEventIn(tx, sessionId, {
          type: "action",
          at,
          payload: action,
          ...(turnId === undefined ? {} : { turnId }),
          ...(stepId === undefined ? {} : { stepId }),
          ...(runId === undefined ? {} : { runId }),
        })
    );
  }

  async startRun({
    sessionId,
    runId,
    trigger,
    at,
    resume,
  }: {
    sessionId: string;
    runId: string;
    trigger: RunTrigger;
    at: number;
    resume?: RunResume;
  }): Promise<void> {
    await this.#db.transaction(
      async (tx) =>
        await appendEventIn(tx, sessionId, {
          type: "run.start",
          at,
          runId,
          payload: { trigger, ...(resume === undefined ? {} : { resume }) },
        })
    );
  }

  async endRun({
    sessionId,
    runId,
    outcome,
    at,
    failure,
  }: {
    sessionId: string;
    runId: string;
    outcome: RunOutcome;
    at: number;
    failure?: string;
  }): Promise<void> {
    await this.#db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: session_event_table.id })
        .from(session_event_table)
        .where(
          and(
            eq(session_event_table.sessionId, sessionId),
            eq(session_event_table.runId, runId),
            eq(session_event_table.type, "run.end")
          )
        )
        .limit(1);

      // A superseded run's own `onFinish` may arrive after its successor wrote
      // the end; the first end is the fact.
      if (existing) {
        return;
      }

      await appendEventIn(tx, sessionId, {
        type: "run.end",
        at,
        runId,
        payload: { outcome, ...(failure === undefined ? {} : { failure }) },
      });
    });
  }

  async listOpenRuns(sessionId: string): Promise<OpenRun[]> {
    const rows = await this.#db
      .select({
        type: session_event_table.type,
        runId: session_event_table.runId,
        at: session_event_table.at,
      })
      .from(session_event_table)
      .where(
        and(
          eq(session_event_table.sessionId, sessionId),
          inArray(session_event_table.type, ["run.start", "run.end"])
        )
      )
      .orderBy(asc(session_event_table.seq));

    const open = new Map<string, number>();
    for (const row of rows) {
      if (!row.runId) {
        continue;
      }
      if (row.type === "run.start") {
        open.set(row.runId, row.at.getTime());
      } else {
        open.delete(row.runId);
      }
    }

    return [...open].map(([runId, startedAt]) => ({ runId, startedAt }));
  }

  async appendRecovery({
    sessionId,
    runId,
    reason,
    settledTurnIds,
    at,
  }: {
    sessionId: string;
    runId: string;
    reason: string;
    settledTurnIds: string[];
    at: number;
  }): Promise<void> {
    await this.#db.transaction(
      async (tx) =>
        await appendEventIn(tx, sessionId, {
          type: "recovery",
          at,
          runId,
          payload: { runId, reason, settledTurnIds },
        })
    );
  }

  async modelHistoryStartTurnId(
    sessionId: string
  ): Promise<string | undefined> {
    const segments = await this.#walkBranch(
      sessionId,
      async (ownerSessionId) =>
        await this.#db
          .select({ turnId: turn_table.turnId, parentId: turn_table.parentId })
          .from(turn_table)
          .where(eq(turn_table.sessionId, ownerSessionId))
    );

    // The boundary is the last compaction on this branch, not anywhere in the
    // session: a compaction on an abandoned branch would move the start of a
    // history that the head does not read. A fork reads its own compaction and
    // the one it inherited, so the walk starts at the newest segment.
    for (const segment of segments.toReversed()) {
      const [row] = await this.#db
        .select({ payload: session_event_table.payload })
        .from(session_event_table)
        .where(
          and(
            eq(session_event_table.sessionId, segment.sessionId),
            eq(session_event_table.type, "step.settle"),
            inArray(
              session_event_table.turnId,
              segment.turns.map((turn) => turn.turnId)
            ),
            sql`json_extract(${session_event_table.payload}, '$.step.type') = 'compaction'`
          )
        )
        .orderBy(desc(session_event_table.seq))
        .limit(1);

      // The newest compaction decides. One that kept no turn replaces the whole
      // history, and an older boundary must not come back through it.
      if (row !== undefined) {
        return retainedFromCompaction(row.payload);
      }
    }

    return undefined;
  }

  async rebuildTurns(sessionId: string): Promise<TurnRecord[]> {
    const rows = await this.#db
      .select()
      .from(session_event_table)
      .where(eq(session_event_table.sessionId, sessionId))
      .orderBy(asc(session_event_table.seq));

    return reduceSessionEvents(rows.map(toSessionEventRecord)).map((turn) =>
      toTurnRecord(turn as RebuiltTurn<AgentToolSet>, sessionId)
    );
  }

  async saveTurn(
    turn: TurnWrite,
    options?: { head?: boolean }
  ): Promise<number> {
    // Upsert: a client resends existing message ids on regenerate. Only the
    // mutable row fields change; parentId and createdAt keep their place.
    await this.#db.transaction(async (tx) => {
      await writeWholeTurnIn(tx, turn);

      // The head and the write succeed or fail together: a failed write leaves
      // neither a dangling row nor a head that points at nothing.
      if (options?.head) {
        await setHeadIn(tx, turn.sessionId, turn.id);
      }
    });

    return 1;
  }

  async saveClaimedTurns({
    sessionId,
    parentTurnId,
    claims,
    head,
  }: {
    sessionId: string;
    parentTurnId?: string | null;
    claims: readonly { inboxId: string; turn: TurnWrite }[];
    head?: boolean;
  }): Promise<readonly string[]> {
    const [firstClaim] = claims;
    if (!firstClaim) {
      return [];
    }

    const byInboxId = new Map<string, TurnWrite>();
    for (const claim of claims) {
      if (claim.turn.sessionId !== sessionId) {
        throw new Error(
          `claim ${claim.inboxId} belongs to another session ${claim.turn.sessionId}`
        );
      }
      byInboxId.set(claim.inboxId, claim.turn);
    }

    return await this.#db.transaction(async (tx) => {
      // The claim and the write share one transaction: deleting no row means
      // another party claimed the whole batch, and no turn may be written then.
      const claimed = await deleteInboxRows(
        tx,
        sessionId,
        claims.map((claim) => claim.inboxId)
      );

      if (claimed.length === 0) {
        throw new InboxItemNotFoundError(firstClaim.inboxId);
      }

      // Recompute the parent chain from the rows that were claimed: a missing
      // row takes no place, so the chain never points at it.
      let parentId = parentTurnId ?? null;
      const written: string[] = [];

      for (const inboxRow of claimed.toSorted(
        (left, right) => left.seq - right.seq
      )) {
        const turn = byInboxId.get(inboxRow.id);
        if (!turn) {
          throw new Error(
            `claimed inbox row ${inboxRow.id} has no turn to write`
          );
        }

        // The key names the unit this item reports. A fork needs it to tell a
        // report it inherits from a unit whose report never comes.
        const write: TurnWrite = {
          ...turn,
          parentId,
          metadata: { noticeRef: inboxRow.dedupeKey },
        };
        await writeWholeTurnIn(tx, write);

        parentId = write.id;
        written.push(write.id);
      }

      const last = written.at(-1);
      if (head && last !== undefined) {
        await setHeadIn(tx, sessionId, last);
      }

      return written;
    });
  }

  async setActiveStream(
    sessionId: string,
    streamId: string,
    { recordActivity }: StreamActivityOption
  ): Promise<number> {
    const result = await this.#db
      .update(session_table)
      .set({
        activeStreamId: streamId,
        status: "running",
        ...(recordActivity ? { updatedAt: new Date() } : {}),
      })
      .where(
        and(eq(session_table.id, sessionId), isNull(session_table.deletedAt))
      );
    return result.rowsAffected;
  }

  async clearActiveStream(
    sessionId: string,
    streamId: string,
    status: SessionEndStatus,
    { recordActivity }: StreamActivityOption
  ): Promise<number> {
    // Compare-and-clear: a stream that has already been superseded leaves the
    // newer stream's marker alone.
    const result = await this.#db
      .update(session_table)
      .set({
        activeStreamId: null,
        status,
        ...(recordActivity ? { updatedAt: new Date() } : {}),
      })
      .where(
        and(
          eq(session_table.id, sessionId),
          eq(session_table.activeStreamId, streamId)
        )
      );
    return result.rowsAffected;
  }

  async markSessionRead(sessionId: string): Promise<number> {
    return await this.#db.transaction(async (tx) => {
      // 只认 `done`：已经起了新回合的会话，或落在 `canceled`/`error` 的会话，
      // 不能被一次读回退成 `idle`。
      const result = await tx
        .update(session_table)
        .set({ status: "idle" })
        .where(
          and(
            eq(session_table.id, sessionId),
            eq(session_table.status, "done"),
            isNull(session_table.deletedAt)
          )
        );

      // 状态没变就什么都没发生：正在跑或已经出错的会话，即使页面调了这里，
      // 也不该丢掉它待投的行。
      if (result.rowsAffected === 0) {
        return 0;
      }

      // 标记已读也算看过这条会话待投的系统通知：这些行指向的回合就在会话记录里。
      // 留着它们，下一次运行把会话重新写成 `done` 时，旧行会和新行一起弹出来。
      await tx
        .update(outbox_item_table)
        .set({ expiredAt: new Date() })
        .where(
          and(
            eq(outbox_item_table.sessionId, sessionId),
            isNull(outbox_item_table.deliveredAt),
            isNull(outbox_item_table.expiredAt)
          )
        );

      return result.rowsAffected;
    });
  }

  async saveStep(step: StepWrite): Promise<number> {
    // One step snapshot is one fact. A later `step.metadata` or
    // `tool.output-denied` writes another snapshot; the reader keeps the newest,
    // and the record keeps both.
    await this.#db.transaction(async (tx) => {
      await assertStepEventRoom(tx, step.sessionId, step.stepId);
      await appendEventIn(tx, step.sessionId, {
        type: "step.settle",
        at: step.updatedAt.getTime(),
        turnId: step.turnId,
        stepId: step.stepId,
        runId: step.streamId,
        stepSeq: await stepSeqForIn(
          tx,
          step.sessionId,
          step.turnId,
          step.stepId
        ),
        payload: { step: step.content },
      });
      await recomputeTurnSummaryIn(tx, step.sessionId, step.turnId);
    });

    return 1;
  }

  async listInboxItems(
    sessionId: string,
    options?: { deliverAt?: DeliverAt }
  ): Promise<InboxItem[]> {
    const conditions = [eq(inbox_item_table.sessionId, sessionId)];

    if (options?.deliverAt) {
      conditions.push(eq(inbox_item_table.deliverAt, options.deliverAt));
    }

    const rows = await this.#db
      .select()
      .from(inbox_item_table)
      .where(and(...conditions))
      .orderBy(asc(inbox_item_table.seq));

    return rows.map(toInboxItem);
  }

  async insertInboxItem(input: EnqueueInboxInput): Promise<InboxItem> {
    // 冲突时把原值写回同一行再 RETURNING：一次往返就能拿到已有行，客户端
    // 重试和并发提交都只会留下一条。
    const [row] = await this.#db
      .insert(inbox_item_table)
      .values({
        sessionId: input.sessionId,
        kind: input.kind,
        dedupeKey: input.dedupeKey,
        deliverAt: input.deliverAt,
        content: input.content,
        payload: input.payload,
      })
      .onConflictDoUpdate({
        target: [inbox_item_table.sessionId, inbox_item_table.dedupeKey],
        set: { dedupeKey: input.dedupeKey },
      })
      .returning();

    if (!row) {
      throw new Error("inbox item insert did not produce a row");
    }

    return toInboxItem(row);
  }

  async listPendingInboxSessionIds(): Promise<string[]> {
    const rows = await this.#db
      .selectDistinct({ sessionId: inbox_item_table.sessionId })
      .from(inbox_item_table);

    return rows.map((row) => row.sessionId);
  }

  /** 删除会话的待办项；`ids` 省略时清空。返回删除的行数。 */
  async deleteInboxItems(
    sessionId: string,
    ids?: readonly string[]
  ): Promise<number> {
    const removed = await deleteInboxRows(this.#db, sessionId, ids);
    return removed.length;
  }

  async applySteeringSteps({
    sessionId,
    turnId,
    streamId,
    messageIds,
  }: {
    sessionId: string;
    turnId: string;
    streamId: string;
    messageIds: string[];
  }): Promise<AgentSteeringStep[]> {
    return await this.#db.transaction(async (tx) => {
      // Delete first, then insert: only rows that still exist reach RETURNING,
      // so a canceled or already-claimed message never becomes a step.
      const claimed = await deleteInboxRows(tx, sessionId, messageIds);

      if (claimed.length === 0) {
        return [];
      }

      const ordered = claimed.toSorted((left, right) => left.seq - right.seq);
      let seq = await nextStepSeqIn(tx, sessionId, turnId);

      const steps: AgentSteeringStep[] = [];

      for (const row of ordered) {
        const turn = row.content as AgentUserTurn;
        const createdAt = row.createdAt.getTime();
        const step: AgentSteeringStep = {
          id: row.id,
          type: "steering",
          createdAt,
          completedAt: createdAt,
          status: "done",
          // A system row is still a system message, not something the user
          // said. The source comes from the row's content so a new source needs
          // no change here.
          ...systemSourceOf(turn),
          content: turn.content.flatMap((userStep) => userStep.content),
        };

        await appendEventIn(tx, sessionId, {
          type: "step.settle",
          at: createdAt,
          turnId,
          stepId: step.id,
          runId: streamId,
          stepSeq: seq,
          payload: { step },
        });

        // The person wrote this while the turn ran; the turn it entered is
        // known only here, so the fact is written with the step.
        await appendEventIn(tx, sessionId, {
          type: "action",
          at: createdAt,
          turnId,
          stepId: step.id,
          runId: streamId,
          payload: {
            kind: "steer",
            turnId,
            text: step.content
              .map((part) => (part.type === "text" ? part.text : ""))
              .join(""),
          },
        });

        steps.push(step);
        seq += 1;
      }

      await recomputeTurnSummaryIn(tx, sessionId, turnId);

      return steps;
    });
  }

  async beginTurn({ turn }: { turn: TurnWrite }): Promise<void> {
    // Force `streaming`: a resumed wait-review turn may still carry its old
    // status in memory, and this row is the crash marker that says it runs now.
    const row = {
      ...toTurnRow(turn),
      status: "streaming" as const,
      completedAt: null,
    };

    await this.#db.transaction(async (tx) => {
      await tx
        .insert(turn_table)
        .values(row)
        .onConflictDoUpdate({
          target: [turn_table.sessionId, turn_table.turnId],
          set: {
            type: row.type,
            status: row.status,
            detail: row.detail,
            runId: row.runId,
            completedAt: row.completedAt,
            updatedAt: row.updatedAt,
          },
        });

      await appendTurnBeginIn(tx, turn);
      await recomputeTurnSummaryIn(tx, turn.sessionId, turn.id);
      await setHeadIn(tx, turn.sessionId, turn.id);
    });
  }

  /**
   * Write a turn's ending, and the steps a caller names.
   *
   * Without `stepIds` it writes only the header: the terminal status lands
   * after `turn.finish` and before the closing loop, so a process that exits
   * between the two does not let recovery turn a finished turn into an error.
   *
   * With a set it writes only those steps. A step that is still running has no
   * snapshot, and a crash must not invent one; a step the journal already wrote
   * needs no second copy, so a turn's ending usually writes the one step that an
   * approval answer changed.
   *
   * @returns rows of the turn that changed; 0 means this turn has no row.
   */
  async updateTurn(
    sessionId: string,
    id: string,
    turn: AgentTurn,
    { stepIds }: { stepIds?: ReadonlySet<string> } = {}
  ): Promise<number> {
    const row = turnRowPatch(turn);
    const turnWhere = and(
      eq(turn_table.sessionId, sessionId),
      eq(turn_table.turnId, id)
    );

    return await this.#db.transaction(async (tx) => {
      const header = await tx.update(turn_table).set(row).where(turnWhere);

      // A turn without a row has no beginning to settle. The caller writes the
      // whole turn, and an event here would be a settlement that the reduce
      // cannot attach to anything.
      if (header.rowsAffected === 0) {
        return 0;
      }

      await appendTurnSettleOnceIn(tx, {
        sessionId,
        turnId: id,
        content: turn,
        at: turn.completedAt ?? Date.now(),
      });

      if (stepIds) {
        for (const step of turn.content) {
          if (!stepIds.has(step.id)) {
            continue;
          }

          await assertStepEventRoom(tx, sessionId, step.id);
          await appendEventIn(tx, sessionId, {
            type: "step.settle",
            at: step.completedAt ?? step.createdAt,
            turnId: id,
            stepId: step.id,
            runId: await lastRunIdOfStep(tx, sessionId, step.id),
            stepSeq: await stepSeqForIn(tx, sessionId, id, step.id),
            payload: { step },
          });
        }
      }

      await recomputeTurnSummaryIn(tx, sessionId, id);

      return header.rowsAffected;
    });
  }

  async insertTimer({
    sessionId,
    toolCallId,
    note,
    dueAt,
    recurrence,
    payload,
  }: TimerInsert): Promise<Timer> {
    return await this.#db.transaction(async (tx) => {
      // 先看这个工具调用有没有排过：重试同一步时返回原来那条，不排第二个。
      const [existing] = await tx
        .select()
        .from(timer_table)
        .where(
          and(
            eq(timer_table.sessionId, sessionId),
            eq(timer_table.toolCallId, toolCallId)
          )
        );

      if (existing) {
        return toTimer(existing);
      }

      // 上限检查和插入在同一个事务里：两个并发的工具调用不能都看到「还差一个」。
      const owned = await tx
        .select({ id: timer_table.id })
        .from(timer_table)
        .where(eq(timer_table.sessionId, sessionId));

      if (owned.length >= TIMER_LIMIT_PER_SESSION) {
        throw new TimerError(
          `session ${sessionId} already has ${owned.length} pending timers; cancel one before setting another`,
          "TIMER_LIMIT_REACHED"
        );
      }

      const [row] = await tx
        .insert(timer_table)
        .values({
          sessionId,
          toolCallId,
          note,
          dueAt: new Date(dueAt),
          recurrence,
          payload,
        })
        .returning();

      if (!row) {
        throw new Error("timer insert did not produce a row");
      }

      return toTimer(row);
    });
  }

  async listTimers(sessionId: string): Promise<Timer[]> {
    const rows = await this.#db
      .select()
      .from(timer_table)
      .where(eq(timer_table.sessionId, sessionId))
      .orderBy(asc(timer_table.dueAt));

    return rows.map(toTimer);
  }

  async cancelTimer(sessionId: string, id: string): Promise<boolean> {
    const result = await this.#db
      .delete(timer_table)
      .where(and(eq(timer_table.sessionId, sessionId), eq(timer_table.id, id)));

    return result.rowsAffected > 0;
  }

  /**
   * 日程的下一次；算不出来就当作没有下一次。
   *
   * 规则只由写入路径产生，所以这里本该算得出来。但一条算不出来的行会每次落回
   * 同一条、每次让事务回滚，所有定时器都不再触发——这是最坏的失败。宁可丢掉这
   * 一条并留下日志，也不让整个扫描循环停摆。
   */
  #nextDueAfter(timer: Timer, now: number): number | null {
    if (timer.recurrence === null) {
      return null;
    }

    try {
      return nextOccurrence(timer.recurrence, {
        from: timer.dueAt,
        after: now,
      });
    } catch (error) {
      logger.warn("[timers] dropping a schedule that cannot advance", error);
      return null;
    }
  }

  /**
   * 取走全部到点的定时器。
   *
   * 写收件箱行和给这一行收尾在同一个事务里：待办项落地和「这一行不再挂在这里」
   * 是同一次提交，所以不存在投了两次或者丢了没投。收尾分两种——跟进用完就删，
   * 日程把 `dueAt` 推到下一次；对日程来说，这条待办项落地和「下一次已经排好」
   * 也是同一次提交。唤醒由扫描循环在提交之后做。
   */
  async fireDueTimers(now: number): Promise<FiredTimer[]> {
    return await this.#db.transaction(async (tx) => {
      const due = await tx
        .select()
        .from(timer_table)
        .where(lte(timer_table.dueAt, new Date(now)))
        .orderBy(asc(timer_table.dueAt));

      const firedTimers: FiredTimer[] = [];

      for (const row of due) {
        const timer = toTimer(row);
        // 下一次在写正文之前算：正文要说「下一次是什么时候」。用 `now` 而不是
        // `dueAt` 往后找，停机期间错过的多次就只投这一次。
        const fired: FiredTimer = {
          ...timer,
          firedAt: now,
          nextDueAt: this.#nextDueAfter(timer, now),
        };
        // 一条日程的两次触发之间，前一条还没被领走时不该各落一行：一次运行会把
        // 它们一起领走，模型就收到 N 条说同一件事的通知。所以键只认 id，冲突时
        // 把正文换成这一次的——待办项仍然只有一条，说的仍然是最新的那一次。
        const dedupeKey = `${TIMER_INBOX_KIND}:${timer.id}`;
        const content = composeTimerTurn(fired);

        await tx
          .insert(inbox_item_table)
          .values({
            sessionId: timer.sessionId,
            kind: TIMER_INBOX_KIND,
            dedupeKey,
            // 到点不是用户插话：排在这次运行之后，不打断正在跑的回合。
            deliverAt: "run-boundary",
            content,
            payload: timer.payload,
          })
          .onConflictDoUpdate({
            target: [inbox_item_table.sessionId, inbox_item_table.dedupeKey],
            set: { dedupeKey, content },
          });

        if (fired.nextDueAt === null) {
          await tx.delete(timer_table).where(eq(timer_table.id, timer.id));
        } else {
          await tx
            .update(timer_table)
            .set({ dueAt: new Date(fired.nextDueAt) })
            .where(eq(timer_table.id, timer.id));
        }

        firedTimers.push(fired);
      }

      return firedTimers;
    });
  }

  /** 挂着的定时器数；日程是其中的子集，预算按总数算。 */
  async timerCounts(): Promise<TimerCounts> {
    const rows = await this.#db
      .select({ id: timer_table.id, recurrence: timer_table.recurrence })
      .from(timer_table);

    return {
      pending: rows.length,
      pendingSchedules: rows.filter((row) => row.recurrence !== null).length,
    };
  }

  /**
   * 记一条发件项。
   *
   * 同一个回合重跑时不再写第二行：唯一索引挡下冲突，这里按「已经记过」处理。
   * 到达时刻显式写毫秒值：列默认的 `unixepoch() * 1000` 只到秒，竞态余量要靠
   * 它算准。
   */
  async recordOutboxItem({
    sessionId,
    turnId,
  }: OutboxRecordInput): Promise<void> {
    await this.#db
      .insert(outbox_item_table)
      .values({ createdAt: new Date(), sessionId, turnId })
      .onConflictDoNothing();
  }

  /**
   * 取一批可以投递的发件项。
   *
   * 条件全部写在 SQL 里，投递器不需要二次判断：会话还在 `done`（有人读过就会
   * 走回 `idle`）、行没过期也没送达、到达时刻已经越过竞态余量、且不早于订阅
   * 时刻（连接建立时不补发）。
   */
  async listOutboxCandidates({
    since,
    before,
    limit,
  }: {
    since: number;
    before: number;
    limit: number;
  }): Promise<OutboxCandidate[]> {
    const rows = await this.#db
      .select({
        id: outbox_item_table.id,
        sessionId: outbox_item_table.sessionId,
        turnId: outbox_item_table.turnId,
        title: session_table.title,
      })
      .from(outbox_item_table)
      .innerJoin(
        session_table,
        eq(session_table.id, outbox_item_table.sessionId)
      )
      .where(
        and(
          isNull(outbox_item_table.deliveredAt),
          isNull(outbox_item_table.expiredAt),
          lte(outbox_item_table.createdAt, new Date(before)),
          gte(outbox_item_table.createdAt, new Date(since)),
          eq(session_table.status, "done")
        )
      )
      .orderBy(asc(outbox_item_table.createdAt))
      .limit(limit);

    return rows;
  }

  /** 盖回执：这些发件项已经以系统通知的形式弹出来了。 */
  async markOutboxDelivered(
    ids: readonly string[],
    at: number
  ): Promise<number> {
    if (ids.length === 0) {
      return 0;
    }

    const result = await this.#db
      .update(outbox_item_table)
      .set({ deliveredAt: new Date(at) })
      .where(
        and(
          inArray(outbox_item_table.id, [...ids]),
          isNull(outbox_item_table.deliveredAt)
        )
      );

    return result.rowsAffected;
  }

  /**
   * 把等太久还没回执的行标成过期；它们不会再被取走。
   *
   * 写进 `expired_at` 的是「决定不再投」的时刻，不是「到达时刻早于它」的那条
   * 线——两者差着过期窗口，混用会让账本读起来像十分钟前就放弃了。
   */
  async expireOutboxBefore({
    deadline,
    now,
  }: {
    deadline: number;
    now: number;
  }): Promise<number> {
    const result = await this.#db
      .update(outbox_item_table)
      .set({ expiredAt: new Date(now) })
      .where(
        and(
          isNull(outbox_item_table.deliveredAt),
          isNull(outbox_item_table.expiredAt),
          lt(outbox_item_table.createdAt, new Date(deadline))
        )
      );

    return result.rowsAffected;
  }

  /** 启动时把残留的待投行全部标过期：上一次进程没投出去的，这一次不补投。 */
  async expirePendingOutbox(at: number): Promise<number> {
    const result = await this.#db
      .update(outbox_item_table)
      .set({ expiredAt: new Date(at) })
      .where(
        and(
          isNull(outbox_item_table.deliveredAt),
          isNull(outbox_item_table.expiredAt)
        )
      );

    return result.rowsAffected;
  }

  /** 删掉早于 `deadline` 的行：送达和过期都只留一段时间的账。 */
  async pruneOutbox(deadline: number): Promise<number> {
    const result = await this.#db
      .delete(outbox_item_table)
      .where(lt(outbox_item_table.createdAt, new Date(deadline)));

    return result.rowsAffected;
  }

  /** 还没送达、也没过期的行数；只读状态用它回答「有没有东西在等」。 */
  async countPendingOutbox(): Promise<number> {
    const [row] = await this.#db
      .select({ pending: count() })
      .from(outbox_item_table)
      .where(
        and(
          isNull(outbox_item_table.deliveredAt),
          isNull(outbox_item_table.expiredAt)
        )
      );

    return row?.pending ?? 0;
  }

  /** Read one turn with its step chain; the outbox takes a body from here. */
  async getTurnRecord(
    sessionId: string,
    turnId: string
  ): Promise<TurnRecord | null> {
    const [row] = await this.#db
      .select()
      .from(turn_table)
      .where(
        and(eq(turn_table.sessionId, sessionId), eq(turn_table.turnId, turnId))
      )
      .limit(1);

    if (!row) {
      return null;
    }

    const stepsByTurn = await readStepChains(this.#db, sessionId, [turnId]);

    return hydrateTurn(row, stepsByTurn.get(turnId) ?? []);
  }
}
