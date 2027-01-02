import type {
  AgentStep,
  AgentTurn,
  AgentUserTurn,
  AllowRule,
  ApprovalPolicy,
  InboxPayload,
  NumberedStep,
  SessionStatus,
  TranscriptPage,
  TranscriptTurnItem,
  TurnDetail,
  TurnStatus,
  TurnStepPage,
  TurnSummary,
} from "@workspace/agent-client";

import type { AgentToolSet } from "../types";

export type {
  NumberedStep,
  SessionStatus,
  TranscriptPage,
  TranscriptTurnItem,
  TurnDetail,
  TurnStatus,
  TurnStepPage,
};

/**
 * Which kind of session a row is.
 *
 * `main`, `side`, and `automation` all run from their own inbox and hold a full
 * transcript. A `side` row belongs to one `main` row through `parentSessionId`
 * until a person promotes it (ADR 0059). An `automation` row is one run of one
 * Automation (ADR 0031). A `subagent` row runs only under its supervising call.
 */
export type SessionKind = "main" | "subagent" | "side" | "automation";

/**
 * Whether a run of this kind starts from the session's own inbox.
 *
 * A `main`, a `side`, and an `automation` session all run from their own inbox.
 * A `subagent` run is started by the call that supervises it, so the inbox never
 * starts one. One predicate, so the runner gates cannot disagree about a new
 * kind.
 */
export const isDirectlyRunnableKind = (kind: SessionKind): boolean =>
  kind !== "subagent";

export type SessionEndStatus = Exclude<SessionStatus, "running">;

/**
 * 这次流标记的写入算不算会话的「最后活动」。
 *
 * 只有回合的开始和结束算：侧边栏按最后活动排序，并把它显示成「3 分钟前」。
 * 开机恢复、清理残留标记、压缩、子会话的收尾都不属于回合，必须传 `false`——
 * 否则一次启动就能把久未使用的会话顶到列表最前。做成必填而不是默认值，是为了
 * 让每个调用点当场表态。
 */
export type StreamActivityOption = { recordActivity: boolean };

/** 一条会话行；字段与持久化层的列一一对应，但不依赖数据库包。 */
export type SessionRecord = {
  id: string;
  title: string;
  metadata: unknown;
  botId: string;
  /**
   * The custom Bot this child session ran as a Delegated Bot; null for a
   * built-in Subagent and for a `main` row.
   *
   * `botId` stays the parent session's Bot (ADR 0032), so a Delegated Bot's
   * transcript belongs to the Bot whose session started it. This column names
   * the target Bot, and it keeps the history readable after that Bot is deleted.
   */
  delegateBotId: string | null;
  projectId: string | null;
  /** Target Computer locked when this session was created. */
  computerId?: string;
  /**
   * `main`, `side`, `automation`, or `subagent`.
   *
   * A `side` row follows a `main` row through {@link parentSessionId} until it is
   * promoted; `subagent` names a background child; `automation` names one run of
   * one Automation.
   */
  kind: SessionKind;
  activeHeadId: string | null;
  activeStreamId: string | null;
  status: SessionStatus;
  forkedFromSessionId: string | null;
  parentSessionId: string | null;
  parentToolCallId: string | null;
  /** The name the parent session reaches this subagent by; null for a `main` row. */
  subagentName: string | null;
  /**
   * The payload the last run started with; null until this session runs.
   *
   * A run needs one, and a deferred item can wake a session that this process
   * has never run — after a restart, nothing else remembers it.
   */
  lastPayload: InboxPayload | null;
  /** The Approval Policy of this session. A run applies it as it is; nothing tightens it. */
  approvalPolicy: ApprovalPolicy;
  /** Structured Allow Rules scoped to this session. */
  allowRules?: AllowRule[];
  /** 删除时刻；有值即「已删」，读路径当它不存在。 */
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/** 写一条会话行；缺省字段由适配器补默认值。 */
export type SessionWrite = {
  id: string;
  title: string;
  metadata?: unknown;
  botId?: string;
  /** The target Bot of a Delegated Bot child; null for a built-in Subagent. */
  delegateBotId?: string | null;
  projectId?: string | null;
  computerId?: string;
  kind?: SessionKind;
  activeHeadId?: string | null;
  forkedFromSessionId?: string | null;
  parentSessionId?: string | null;
  parentToolCallId?: string | null;
  subagentName?: string | null;
  approvalPolicy?: ApprovalPolicy;
  allowRules?: AllowRule[];
};

/** One entry of the turn list: the turn's place in the branch and its short form. */
export type TurnSummaryEntry = {
  id: string;
  type: string;
  parentId: string | null;
  status: TurnStatus;
  createdAt: Date;
  metadata?: unknown;
  summary: TurnSummary | null;
};

/** A run that started and has no recorded end. */
export type OpenRun = {
  runId: string;
  startedAt: number;
};

/** 一条 turn 行的领域字段；物理 `rowId` 由存储适配器生成，不在这里。 */
export type TurnRow = {
  turnId: string;
  sessionId: string;
  type: string;
  metadata: unknown;
  parentId: string | null;
  status: TurnStatus;
  detail: unknown;
  /** The run that opened this turn, when a run did. */
  runId: string | null;
  /** The turn list's short form, reduced from this turn's own steps. */
  summary: TurnSummary | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/** 写一条 turn 所需的行字段；status/detail/completedAt 由 content 推导。 */
export type TurnWrite = {
  /** 业务 turn id；只在会话内唯一，fork 复制时保持不变。 */
  id: string;
  sessionId: string;
  type: string;
  metadata?: unknown;
  parentId?: string | null;
  /** The run that opened this turn; absent when nothing ran it. */
  runId?: string | null;
  createdAt: Date;
  content: AgentTurn<AgentToolSet>;
};

/** 从存储读出的 turn 行；`rowId` 是物理自增主键，不进领域对象。 */
export type TurnTableRow = TurnRow & { rowId: number };

/**
 * How a reader bounds the branch it asks for.
 *
 * `activeStreamId` is the run a reader watches: with it, the steps of that run
 * are hidden on a streaming turn, because the client rebuilds them from the
 * stream's replay and returning them too would draw the same text twice.
 *
 * `fromTurnId` bounds the read to that turn and later, so a model-history read
 * does not pull a long session's whole past for one step.
 *
 * `tailTurns` keeps the newest turns, 1 or more. The store reads the newest rows
 * of each segment and their step chains only, so a reader that asks about the
 * head of the record — the open Tool calls of a parked child — pays the same
 * after a thousand turns as after five.
 */
export type TurnBranchRead = {
  activeStreamId?: string;
  fromTurnId?: string;
  tailTurns?: number;
};

/** 一条读出的 turn：turn 行 + 由 step 表拼出的 content。 */
export type TurnRecord = Omit<TurnTableRow, "rowId" | "turnId"> & {
  /** 业务 turn id，与 `content.id` 相同。 */
  id: string;
  content: AgentTurn<AgentToolSet>;
};

/** A step-boundary inbox item claimed and persisted as a user turn. */
export type ClaimedSteeringTurn = {
  inboxItemId: string;
  turn: AgentUserTurn;
};

/** 写一条 step 行；物理 `rowId` 由存储适配器生成，不在这里。 */
export type StepWrite = {
  /** 业务 step id；只在会话内唯一。 */
  stepId: string;
  turnId: string;
  sessionId: string;
  seq: number;
  streamId: string | null;
  type: AgentStep<AgentToolSet>["type"];
  status: AgentStep<AgentToolSet>["status"];
  content: AgentStep<AgentToolSet>;
  createdAt: Date;
  updatedAt: Date;
};
