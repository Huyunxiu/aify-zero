import type {
  AgentStep,
  AgentTurn,
  AgentUserTurn,
  ApprovalPolicy,
  InboxPayload,
  TurnSummary,
} from "@workspace/agent-client";

import type { AgentToolSet } from "../types";
import type { TurnDetail } from "./turn-record";

export type SessionKind = "main" | "subagent";

/**
 * How a session ended, or that it has not run yet.
 *
 * `canceled` means someone stopped the run. `timed-out` means the wall clock
 * stopped it: nobody decided, the limit ran out. The parent reads that word in
 * the notice and acts on it, so the two cannot share one status.
 */
export type SessionStatus =
  | "idle"
  | "running"
  | "wait_review"
  | "done"
  | "canceled"
  | "timed-out"
  | "error";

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
  projectId: string | null;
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
  projectId?: string | null;
  kind?: SessionKind;
  activeHeadId?: string | null;
  forkedFromSessionId?: string | null;
  parentSessionId?: string | null;
  parentToolCallId?: string | null;
  subagentName?: string | null;
  approvalPolicy?: ApprovalPolicy;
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

/** One settled step paired with its monotonic position in the turn. */
export type NumberedStep = {
  stepSeq: number;
  step: AgentStep<AgentToolSet>;
};

/** One turn item returned by the paginated IM transcript query. */
export type TranscriptTurnItem = {
  id: string;
  type: AgentTurn["type"];
  parentId: string | null;
  status: TurnStatus;
  createdAt: number;
  completedAt?: number;
  metadata: unknown;
  detail: TurnDetail;
  summary: TurnSummary;
  surfacedSteps: NumberedStep[];
};

/** One page of an IM-style transcript with live child subagent statuses. */
export type TranscriptPage = {
  items: TranscriptTurnItem[];
  subagentStatuses: Record<string, SessionStatus>;
  hasMore: boolean;
  nextBeforeTurnId?: string;
};

/** One page of a turn's step chain, ordered oldest-first within the page. */
export type TurnStepPage = {
  steps: NumberedStep[];
  hasMore: boolean;
  nextBeforeStepSeq?: number;
};

/** A run that started and has no recorded end. */
export type OpenRun = {
  runId: string;
  startedAt: number;
};

export type TurnStatus =
  | "streaming"
  | "done"
  | "wait_review"
  | "aborted"
  | "error";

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
