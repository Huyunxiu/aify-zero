import type {
  ActionPayload,
  AgentTurn,
  ApprovalPolicy,
  DeliverAt,
  EnqueueInboxInput,
  InboxItem,
  InboxPayload,
  RunOutcome,
  RunResume,
  RunTrigger,
  SessionEventInput,
  SessionEventRecord,
} from "@workspace/agent-client";

import type { AgentToolSet } from "../types";
import type {
  ClaimedSteeringTurn,
  OpenRun,
  SessionEndStatus,
  SessionKind,
  SessionRecord,
  SessionWrite,
  StepWrite,
  StreamActivityOption,
  TranscriptPage,
  TurnRecord,
  TurnStepPage,
  TurnSummaryEntry,
  TurnWrite,
} from "./types";

export type {
  ClaimedSteeringTurn,
  NumberedStep,
  OpenRun,
  SessionEndStatus,
  SessionKind,
  SessionRecord,
  SessionStatus,
  SessionWrite,
  StepWrite,
  StreamActivityOption,
  TranscriptPage,
  TranscriptTurnItem,
  TurnRecord,
  TurnRow,
  TurnStatus,
  TurnStepPage,
  TurnSummaryEntry,
  TurnTableRow,
  TurnWrite,
} from "./types";
export { isDirectlyRunnableKind } from "./types";
export { compactDetail } from "./turn-record";
export type { RecordedStep } from "./turn-record";
export type { TurnDetail } from "./turn-record";

export interface AgentStore {
  /**
   * 按时间列出会话。
   *
   * `kind` 是必填的，没有默认值：会话表里同时躺着用户的会话和子 agent 的
   * transcript，漏掉这个条件不会报错，只会让子 agent 悄悄混进列表——侧边栏
   * 被填满、分页游标跟着错位。做成必填，漏传就是编译错误。
   */
  listSessions({
    cursor,
    limit,
    direction,
    kind,
    projectId,
  }: {
    cursor?: string;
    limit?: number;
    direction?: "asc" | "desc";
    kind: SessionKind;
    /** 按项目收窄；省略时列出所有项目的会话。 */
    projectId?: string;
  }): Promise<SessionRecord[]>;

  /**
   * 找回一次 `task` 调用派生出的子会话。
   *
   * 父 turn 被 resume 时同一个调用会再执行一遍，靠这对 (父会话, 工具调用 id)
   * 认出已经跑过的那次，接着它的 transcript 往下走，而不是新建一行再从头跑。
   * 没有派生的调用返回 null。
   */
  findSessionByParentToolCall({
    parentSessionId,
    toolCallId,
  }: {
    parentSessionId: string;
    toolCallId: string;
  }): Promise<SessionRecord | null>;

  /**
   * Find a child session by the name its parent session reaches it by.
   *
   * The name is scoped to the parent session: two parents can each hold `AGENT-1`, and
   * neither can reach the other's. A name the parent never handed out finds nothing.
   */
  findSessionBySubagentName({
    parentSessionId,
    name,
  }: {
    parentSessionId: string;
    name: string;
  }): Promise<SessionRecord | null>;

  /**
   * 一个会话派生出的全部子会话，按父会话 id 找。
   *
   * 用来收拾父会话停掉之后的残局。子 agent 的流注册在它自己的会话名下，父的
   * stop 扫不到；进程被杀时子会话那一行会连着 `activeStreamId` 一起留下，只有
   * 这里能把它们找回来清干净。
   */
  listChildSessions(parentSessionId: string): Promise<SessionRecord[]>;

  /**
   * The Side Sessions of one host session, newest activity first.
   *
   * A Side Session is `kind: "side"` with `parentSessionId` naming its host
   * (ADR 0059). The list is the switcher's order and the delete guard's input:
   * a promoted row is `main` and is not here.
   */
  listSideSessions(hostSessionId: string): Promise<SessionRecord[]>;

  /**
   * Promote a Side Session: `kind: "main"` and no host.
   *
   * `forkedFromSessionId`, `activeHeadId`, and `updatedAt` stay as they are, so
   * the new top-level session keeps its inherited transcript and its place in
   * the order. A row that is not a live Side Session reports zero.
   */
  promoteSession(sessionId: string): Promise<number>;

  saveSession(session: SessionWrite): Promise<boolean>;

  getSessionById(sessionId: string): Promise<SessionRecord | null>;

  updateSessionById(sessionId: string, title: string): Promise<number>;

  /** Change the Approval Policy of a session and return the row count. */
  setSessionApprovalPolicy(
    sessionId: string,
    policy: ApprovalPolicy
  ): Promise<number>;

  /**
   * 读会话行，不过滤删除。
   *
   * 只给两条路径用：建会话（删掉的行不能被当成「已存在」悄悄放行）和删除本身
   * （判断是不是已经删过）。其余读路径一律走 `getSessionById`。
   */
  findSessionRow(sessionId: string): Promise<SessionRecord | null>;

  /**
   * 软删除一个会话：写上 `deletedAt`，并清掉它名下还没发生的事。
   *
   * 按 `parentSessionId` 递归派生子会话，一起处理；全部在一个事务里，要么全成
   * 要么全不成。`removed: false` 表示这一行已经被删过——两个窗口同时删，只有
   * 一边为真。
   */
  deleteSession(
    sessionId: string,
    deletedAt: Date
  ): Promise<{ removed: boolean; sessionIds: string[] }>;

  /**
   * 一个会话派生出的全部会话 id，含它自己。
   *
   * 删除要在事务之外先停任务：任务还在写的时候删行，删完又会冒出新的。事务里
   * 会再走一遍同样的子树，以事务里的结果为准。
   */
  listSessionSubtreeIds(sessionId: string): Promise<string[]>;

  /**
   * The whole branch: turn rows plus the step chain that the record holds.
   *
   * `activeStreamId` is the run a reader is watching. With it, the steps of that
   * run are hidden on a streaming turn: the client rebuilds them from the
   * stream's replay, and returning them too would draw the same text twice. The
   * steps of an earlier run stay.
   *
   * `fromTurnId` bounds the read to that turn and later. A model-history read
   * passes the turn the last compaction kept, so a long session does not read
   * its whole past for one step.
   *
   * `tailTurns` keeps the newest turns of that range, 1 or more. A reader that
   * asks about the head of the record — the open Tool calls of a parked child —
   * passes it, so the read stays the same size when the child has run for days.
   */
  getBranchTurns(
    sessionId: string,
    options?: {
      activeStreamId?: string;
      fromTurnId?: string;
      tailTurns?: number;
    }
  ): Promise<TurnRecord[]>;

  /**
   * Range B: one page of one turn's step chain.
   *
   * Defaults to backward paging from the newest steps (returned oldest-first
   * within the page) when `afterStepSeq` is absent. Resolves ancestor turns on
   * forked sessions and reduces each step to its newest snapshot.
   */
  listTurnSteps(input: {
    sessionId: string;
    turnId: string;
    beforeStepSeq?: number;
    afterStepSeq?: number;
    limit?: number;
  }): Promise<TurnStepPage>;

  /**
   * One page of the IM transcript: latest turns (or turns before `beforeTurnId`),
   * only the targeted `surfacedSteps` pointed to by `TurnSummary`, and live
   * statuses for surfaced subagents.
   */
  listTranscriptPage(input: {
    sessionId: string;
    beforeTurnId?: string;
    limit?: number;
    activeStreamId?: string;
  }): Promise<TranscriptPage>;

  /**
   * Range A: the turn list, which reads only the turn rows.
   *
   * It never reads a step, so a long session opens at once. A turn that a reader
   * opens asks {@link listTurnSteps} for its chain.
   */
  listTurnSummaries(sessionId: string): Promise<TurnSummaryEntry[]>;

  /**
   * Range D: the timeline of one session, in `seq` order.
   *
   * It includes step events and the facts around them: a run's start and end, a
   * recovery, and what a person did. A reader that does not know an event type
   * skips it.
   */
  listSessionEvents(input: {
    sessionId: string;
    afterSeq?: number;
    limit?: number;
  }): Promise<SessionEventRecord[]>;

  /** Append one fact to the record and return its `seq`. */
  appendSessionEvent(input: {
    sessionId: string;
    event: SessionEventInput;
  }): Promise<number>;

  /**
   * Record what a person did: a setting change, an approval answer, a steering
   * message, or a stop.
   *
   * It is written even when the value did not change: "I clicked and nothing
   * happened" is the bug this record is for.
   */
  appendAction(input: {
    sessionId: string;
    action: ActionPayload;
    at: number;
    turnId?: string;
    stepId?: string;
    runId?: string;
  }): Promise<number>;

  /** Record that a run began. */
  startRun(input: {
    sessionId: string;
    runId: string;
    trigger: RunTrigger;
    at: number;
    resume?: RunResume;
  }): Promise<void>;

  /**
   * Record that a run ended. Safe to call twice: a run that already ended is
   * left alone, so a late `onFinish` from a superseded run changes nothing.
   */
  endRun(input: {
    sessionId: string;
    runId: string;
    outcome: RunOutcome;
    at: number;
    failure?: string;
  }): Promise<void>;

  /**
   * The runs of one session that started and have no `run.end`.
   *
   * By construction, an unpaired start means a crash: a superseded run gets its
   * end from the run that replaced it.
   */
  listOpenRuns(sessionId: string): Promise<OpenRun[]>;

  /** Record that the host closed a run left open by a crash. It does not write `run.end`. */
  appendRecovery(input: {
    sessionId: string;
    runId: string;
    reason: string;
    settledTurnIds: string[];
    at: number;
  }): Promise<void>;

  /**
   * The earliest turn a model-history read needs.
   *
   * The last compaction on the branch decides it: the record names the turn the
   * projection keeps, and everything before it is already a checkpoint. A full
   * compaction keeps no turn, so the whole branch is loaded.
   */
  modelHistoryStartTurnId(sessionId: string): Promise<string | undefined>;

  /**
   * Rebuild the branch from the record.
   *
   * The rows are a read model of the events, so this is the invariant a test
   * checks and the repair path a broken row takes. It writes nothing.
   */
  rebuildTurns(sessionId: string): Promise<TurnRecord[]>;

  /**
   * Records the stream currently running for the session and moves it to
   * `running`, in one write so the two cannot disagree.
   *
   * `activeStreamId` is the stream's identity, not the session's state: the
   * in-memory stream registry is what actually holds the running turn, and this
   * is the hint a freshly loaded client reads to find it again. The session's
   * state is `status`. Together they hold one invariant —
   * `activeStreamId != null` exactly when the status is a live one — which is
   * why neither is ever written without the other.
   */
  setActiveStream(
    sessionId: string,
    streamId: string,
    options: StreamActivityOption
  ): Promise<number>;

  /**
   * Remember the payload a run started with.
   *
   * It is the snapshot a deferred wake needs when this process has never run the
   * session: a timer carries its own, and a crash-recovery notice has only this
   * row to go on.
   */
  setLastPayload(sessionId: string, payload: InboxPayload): Promise<number>;

  /**
   * Clears the marker only while it still names this `streamId`, and settles
   * the session into `status` in the same write. A stream that was replaced by
   * a newer one must not wipe the newer one's marker when its own pump
   * finishes.
   */
  clearActiveStream(
    sessionId: string,
    streamId: string,
    status: SessionEndStatus,
    options: StreamActivityOption
  ): Promise<number>;

  /**
   * Retires the unread mark a finished turn left behind, by moving a session
   * out of `done` and back to `idle`.
   *
   * Scoped to `done` so it cannot walk over a live one: a session that is
   * `running`, or already settled into `canceled`/`error`, is left alone. It
   * also leaves `activeStreamId` untouched — the stream's marker is not this
   * call's business.
   *
   * @returns rows changed, so a caller can tell a real read from a no-op.
   */
  markSessionRead(sessionId: string): Promise<number>;

  /**
   * 写一条完整 turn：turn 行 + 它的全部 step。
   *
   * 用于兜底写入一条还没落库的 turn。upsert 时只更新可变的行字段，保留原有
   * parentId 和 createdAt。
   *
   * 带 `head` 时，同一事务里把这条 turn 设为 branch 的新 head。turn 只追加，
   * 压缩记录切点而不把自己插进 branch 中间，所以 head 永远指向末尾的那条。
   */
  saveTurn(turn: TurnWrite, options?: { head?: boolean }): Promise<number>;

  /**
   * 把一批由收件箱领取的 turn 追加进 branch。
   *
   * 删除收件箱行、写 turn、串父链和设 head 在同一个事务里完成。领取以删除的
   * 结果为准：被取消或并发领走的行退出这一批，其余照常写。一条都没领到时抛
   * `InboxItemNotFoundError`，调用方据此知道整批已被别人领走。
   *
   * 父链由这里按领取顺序重算，忽略 `claims[].turn.parentId`：批次里的某一条
   * 被取消时，调用方预先算好的链会指向没写进去的 turn，branch 会从此断掉。
   *
   * @returns 实际写入的 turn id，顺序就是它们在 branch 里的顺序。
   */
  saveClaimedTurns(input: {
    sessionId: string;
    /** 这一批追加到哪条之后；省略表示接在 branch 开头。 */
    parentTurnId?: string | null;
    claims: readonly { inboxId: string; turn: TurnWrite }[];
    /** 写完后把 head 设到最后一条写入的 turn。 */
    head?: boolean;
  }): Promise<readonly string[]>;

  /**
   * Append one step snapshot.
   *
   * A later snapshot is another fact: a step can be created in one run and
   * updated in the next by `step.metadata` or `tool.output-denied`, and it keeps
   * the run that created it. The record keeps every version; the read model
   * keeps the last one.
   */
  saveStep(step: StepWrite): Promise<number>;

  /**
   * 按 seq 列出会话的待办项，可只取某一种交付边界。
   *
   * 领取成功时行会被删除，所以这里只返回仍然待领取的内容。
   */
  listInboxItems(
    sessionId: string,
    options?: { deliverAt?: DeliverAt }
  ): Promise<InboxItem[]>;

  /**
   * 幂等入队一条待办项。
   *
   * `(sessionId, dedupeKey)` 冲突时返回已有行，客户端重试不会产生两条。
   */
  insertInboxItem(input: EnqueueInboxInput): Promise<InboxItem>;

  /**
   * 列出收件箱里还有待办项的会话。
   *
   * 启动扫描用它：进程退出时队列没跑完的会话，重启后要各唤醒一次。
   */
  listPendingInboxSessionIds(): Promise<string[]>;

  /** 删除会话的待办项；`ids` 省略时清空。返回删除的行数。 */
  deleteInboxItems(sessionId: string, ids?: readonly string[]): Promise<number>;

  /**
   * Atomically claim step-boundary inbox items, settle the running assistant
   * turn, and write one user turn per claimed item.
   *
   * Deleting the inbox rows, settling the assistant turn, writing the user
   * turns, and updating `activeHeadId` share one transaction. If no rows remain
   * to claim, the assistant turn is left untouched and an empty array returns.
   */
  claimSteeringTurns(input: {
    sessionId: string;
    assistantTurn: AgentTurn<AgentToolSet>;
    streamId: string;
    messageIds: string[];
    settledAt: number;
  }): Promise<ClaimedSteeringTurn[]>;

  /**
   * 回合开始时先把 turn 行写成 `streaming`，并把它设为 branch head。
   *
   * It appends `turn.begin` and writes the row it implies, so the crash marker is
   * one fact: a process that exits mid-turn leaves the row `streaming`, and
   * startup recovery settles that turn. An approval answer re-opens the same
   * turn: the reduce applies the new `turn.begin` and the two agree again.
   */
  beginTurn({ turn }: { turn: TurnWrite }): Promise<void>;

  /**
   * Write a turn's ending, and the steps a caller names.
   *
   * `stepIds` omitted writes only status/detail/completedAt: the terminal status
   * lands after `turn.finish` and before the closing loop, so a process that
   * exits between the two does not let recovery turn a finished turn into an
   * error.
   *
   * With a set, only those steps get a new snapshot. A step's position is its
   * index in content; a turn's steps only append, so the index is stable. The
   * journal already wrote what it saw, so a turn's ending usually adds the one
   * step that an approval answer changed.
   *
   * `sessionId` is required: a business id is unique only inside a session, so
   * two sessions can hold the same turn id.
   *
   * @returns the turn rows that changed; 0 means this turn has no row.
   */
  updateTurn(
    sessionId: string,
    id: string,
    turn: AgentTurn,
    options?: { stepIds?: ReadonlySet<string> }
  ): Promise<number>;
}
