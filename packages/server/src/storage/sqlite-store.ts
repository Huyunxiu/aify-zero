import type {
  ActionPayload,
  AgentToolSet,
  AgentTurn,
  AllowRule,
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
  ViewProjection,
} from "@workspace/agent-client";
import type {
  AgentStore,
  ClaimedSteeringTurn,
  FiredTimer,
  OpenRun,
  OutboxRecordInput,
  OutboxRecorder,
  RecoveryStore,
  SessionEndStatus,
  StepWrite,
  StreamActivityOption,
  Timer,
  TimerCounts,
  TimerInsert,
  TimerStore as TimerPort,
  TranscriptPage,
  TurnBranchRead,
  TurnRecord,
  TurnStepPage,
  TurnSummaryEntry,
  TurnWrite,
} from "@workspace/agent/store";
import type { Database, SessionModel } from "@workspace/db";

import type { MemoryLifecycleEvent } from "../memory/adapter";
import type {
  OutboxCandidate,
  OutboxStore as OutboxPort,
} from "../outbox/types";
import type { AllowRuleRepository } from "./allow-rule.repository";
import type { ForkDeliverableReferences } from "./deliverable-fork-references";
import { SqliteEventLog } from "./event-log/sqlite";
import type { SessionEventLog } from "./event-log/types";
import { DEFAULT_COMPRESS_IDLE_DAYS } from "./event-log/types";
import { ForkReferencedReads } from "./fork-referenced-reads";
import { InboxStore } from "./inbox-store";
import { LiveSpanRegistry } from "./live-span-registry";
import { OutboxStore } from "./outbox-store";
import { RunStore } from "./run-store";
import { SessionEventStore } from "./session-event-store";
import { SessionLifecycle } from "./session-lifecycle";
import { createSessionLocks } from "./session-lock";
import type { SessionLocks } from "./session-lock";
import { SessionMaintenance } from "./session-maintenance";
import { SessionStore } from "./session-store";
import type { SaveSessionInput, StoredSessionModel } from "./session-store";
import { StepStore } from "./step-store";
import { TimerStore } from "./timer-store";
import { TraceSpanStore } from "./trace-span-store";
import type { RecordTraceSpanInput } from "./trace-span-store";
import { TranscriptIndex } from "./transcript-index";
import { TurnBranch } from "./turn-branch";
import { TurnStore } from "./turn-store";
import type { SettledTurn } from "./turn-store";

export { DEFAULT_SESSION_PAGE_SIZE } from "./session-store";
export { DEFAULT_SESSION_EVENT_PAGE_SIZE } from "./session-event-store";
export {
  DEFAULT_TURN_STEP_PAGE_SIZE,
  MAX_TURN_STEP_PAGE_SIZE,
} from "./step-store";
export { MAX_TRANSCRIPT_PAGE_SIZE } from "./turn-branch";

/** What one store instance composes over its database. */
export type SQLiteStoreOptions = {
  /**
   * The Session Event Log backend.
   *
   * A unit test that opens the store on a bare database handle gets the table
   * backend, which is the same behavior this store had before the port existed.
   * The runtime injects the backend that `AIFY_EVENT_STORE` selects.
   */
  readonly eventLog?: SessionEventLog;
  /** The per-session lock registry. One runtime owns one registry. */
  readonly locks?: SessionLocks;
  /** The idle days before a hot log becomes cold; 0 disables compression. */
  readonly compressIdleDays?: number;
  /** Shared normalized Allow Rule repository; defaults to one bound to `db`. */
  readonly allowRules?: AllowRuleRepository;
  /**
   * Receives one neutral lifecycle event after a session write lands.
   *
   * The composition root binds the Memory Adapter here at construction: the
   * adapter reads from this store, so it exists after the store does.
   */
  readonly onMemoryLifecycleEvent?: (
    event: MemoryLifecycleEvent
  ) => Promise<void> | void;
  /**
   * The source Artifact ids of a Fork and the Fork's own Artifact ids.
   *
   * A reader applies this map to the turns it inherits, so a presenter in an
   * inherited turn opens the Fork's Artifact. The runtime always supplies it; a
   * test that opens the store alone omits it.
   */
  readonly forkDeliverableReferences?: (
    sessionId: string
  ) => Promise<ForkDeliverableReferences>;
  /** Shared in-memory registry for active running Trace Spans. */
  readonly liveSpans?: LiveSpanRegistry;
};

/**
 * The SQLite adapter of every port the server uses.
 *
 * Each method delegates to the unit that owns its concept. The unit opens the
 * transaction of its own rule, so this class holds no SQL and no transaction.
 * The Session Event Log is the one unit behind a port, because two backends
 * implement it.
 */
export class SQLiteStore
  implements AgentStore, RecoveryStore, OutboxRecorder, TimerPort, OutboxPort
{
  readonly #sessions: SessionStore;
  readonly #turns: TurnStore;
  readonly #branch: TurnBranch;
  readonly #steps: StepStore;
  readonly #events: SessionEventStore;
  readonly #inbox: InboxStore;
  readonly #outbox: OutboxStore;
  readonly #timers: TimerStore;
  readonly #runs: RunStore;
  readonly #traceSpans: TraceSpanStore;
  readonly #liveSpans: LiveSpanRegistry;
  readonly #transcripts: TranscriptIndex;
  readonly #reads: ForkReferencedReads;
  readonly #lifecycle: SessionLifecycle;
  readonly #maintenance: SessionMaintenance;

  constructor(db: Database, options: SQLiteStoreOptions = {}) {
    const locks = options.locks ?? createSessionLocks();
    const eventLog = options.eventLog ?? new SqliteEventLog(db, locks);
    this.#transcripts = new TranscriptIndex(db);
    this.#sessions = new SessionStore(db, options.allowRules);
    const onTurnSettled = async (settled: SettledTurn): Promise<void> => {
      await this.#transcripts.indexSettledTurn(settled);
    };
    this.#turns = new TurnStore(db, {
      events: eventLog,
      locks,
      onSettled: onTurnSettled,
    });
    this.#branch = new TurnBranch(db, eventLog);
    this.#steps = new StepStore(db, {
      events: eventLog,
      locks,
      resolveTurnOwner: (sessionId, turnId) =>
        this.#branch.findTurnOwnerSessionId(sessionId, turnId),
    });
    this.#reads = new ForkReferencedReads({
      branch: this.#branch,
      steps: this.#steps,
      ...(options.forkDeliverableReferences === undefined
        ? {}
        : { forkDeliverableReferences: options.forkDeliverableReferences }),
    });
    this.#events = new SessionEventStore({
      events: eventLog,
      locks,
    });
    this.#inbox = new InboxStore(db, {
      events: eventLog,
      locks,
      onSettled: onTurnSettled,
    });
    this.#outbox = new OutboxStore(db, eventLog);
    this.#timers = new TimerStore(db);
    this.#runs = new RunStore({ events: eventLog, locks });
    this.#traceSpans = new TraceSpanStore(db, { events: eventLog, locks });
    this.#liveSpans = options.liveSpans ?? new LiveSpanRegistry();
    this.#lifecycle = new SessionLifecycle({
      sessions: this.#sessions,
      turns: this.#turns,
      branch: this.#branch,
      transcripts: this.#transcripts,
      ...(options.onMemoryLifecycleEvent === undefined
        ? {}
        : { onMemoryLifecycleEvent: options.onMemoryLifecycleEvent }),
    });
    this.#maintenance = new SessionMaintenance({
      sessions: this.#sessions,
      turns: this.#turns,
      transcripts: this.#transcripts,
      eventLog,
      compressIdleDays: options.compressIdleDays ?? DEFAULT_COMPRESS_IDLE_DAYS,
    });
  }

  /** The recall index, for the Bot Memory tools. */
  get transcripts(): TranscriptIndex {
    return this.#transcripts;
  }

  /** Derived SQLite Trace Span store. */
  get traceSpans(): TraceSpanStore {
    return this.#traceSpans;
  }

  /** In-memory registry of active running Trace Spans. */
  get liveSpans(): LiveSpanRegistry {
    return this.#liveSpans;
  }

  /** Record one settled Trace Span to both the Session Event Log and SQLite. */
  async recordTraceSpan(input: RecordTraceSpanInput): Promise<number> {
    return await this.#traceSpans.recordSpan(input);
  }

  /** Rebuild turn, step_index, step_tag, and trace_span rows from events.jsonl. */
  async rebuildSessionIndexes(sessionId: string): Promise<number> {
    return await this.#turns.reconcile(sessionId);
  }

  /**
   * Compress the hot logs of idle sessions.
   *
   * `now` is a parameter, so a test proves the idle window without sleeping.
   * A session that runs now is never sealed: its run still writes the file.
   * @param options - the clock to measure idle time with.
   * @returns how many sessions became cold.
   */
  async compressIdleEventLogs(options: { now?: number } = {}): Promise<number> {
    return await this.#maintenance.compressIdleEventLogs(options);
  }

  /**
   * Converge the rows of interrupted sessions back to their record.
   *
   * The startup path runs this before it settles interrupted runs, so recovery
   * reads rows that the record explains.
   * @returns how many rows this pass wrote.
   */
  async reconcileInterruptedEventLogs(): Promise<number> {
    return await this.#maintenance.reconcileInterruptedEventLogs();
  }

  /**
   * Index the main sessions that the recall index does not hold yet.
   *
   * A session with no indexed row predates this feature, or a rebuild removed
   * its rows. The Session Event Log is the source of truth, so the turns are
   * rebuilt from it. A second run finds the rows and does nothing.
   *
   * A pass that stopped halfway leaves a session with some rows. The normal
   * run skips it; `force` drops the session's rows and rebuilds them from the
   * log, so a full rebuild is always one call away.
   */
  async backfillTranscriptIndex(
    options: { force?: boolean } = {}
  ): Promise<number> {
    return await this.#maintenance.backfillTranscriptIndex(options);
  }

  async listSessions(input: {
    cursor?: string;
    limit?: number;
    direction?: "asc" | "desc";
    kind: SessionModel["kind"];
    projectId?: string;
    botId?: string;
  }): Promise<StoredSessionModel[]> {
    return await this.#sessions.listSessions(input);
  }

  async findSessionByParentToolCall(input: {
    parentSessionId: string;
    toolCallId: string;
  }): Promise<StoredSessionModel | null> {
    return await this.#sessions.findSessionByParentToolCall(input);
  }

  async findSessionBySubagentName(input: {
    parentSessionId: string;
    name: string;
  }): Promise<StoredSessionModel | null> {
    return await this.#sessions.findSessionBySubagentName(input);
  }

  async listChildSessions(
    parentSessionId: string
  ): Promise<StoredSessionModel[]> {
    return await this.#sessions.listChildSessions(parentSessionId);
  }

  async listSideSessions(hostSessionId: string): Promise<StoredSessionModel[]> {
    return await this.#sessions.listSideSessions(hostSessionId);
  }

  async promoteSession(sessionId: string): Promise<number> {
    return await this.#lifecycle.promoteSession(sessionId);
  }

  async listInterruptedSessions(): Promise<StoredSessionModel[]> {
    return await this.#sessions.listInterruptedSessions();
  }

  async listSessionsHoldingAnAnswer(): Promise<StoredSessionModel[]> {
    return await this.#sessions.listSessionsHoldingAnAnswer();
  }

  async saveSession(session: SaveSessionInput): Promise<boolean> {
    return await this.#lifecycle.saveSession(session);
  }

  async listSessionsByBotId(botId: string): Promise<StoredSessionModel[]> {
    return await this.#sessions.listSessionsByBotId(botId);
  }

  async listSessionsByBotOrDelegateBotId(
    botId: string
  ): Promise<StoredSessionModel[]> {
    return await this.#sessions.listSessionsByBotOrDelegateBotId(botId);
  }

  async getSessionById(sessionId: string): Promise<StoredSessionModel | null> {
    return await this.#sessions.getSessionById(sessionId);
  }

  async findSessionRow(sessionId: string): Promise<StoredSessionModel | null> {
    return await this.#sessions.findSessionRow(sessionId);
  }

  async setLastPayload(
    sessionId: string,
    payload: InboxPayload
  ): Promise<number> {
    return await this.#sessions.setLastPayload(sessionId, payload);
  }

  async listSessionSubtreeIds(sessionId: string): Promise<string[]> {
    return await this.#sessions.listSessionSubtreeIds(sessionId);
  }
  async listAncestorSessionIds(sessionId: string): Promise<string[]> {
    return await this.#sessions.listAncestorSessionIds(sessionId);
  }

  async deleteSession(
    sessionId: string,
    deletedAt: Date
  ): Promise<{ removed: boolean; sessionIds: string[] }> {
    return await this.#lifecycle.deleteSession(sessionId, deletedAt);
  }

  async updateSessionById(sessionId: string, title: string): Promise<number> {
    return await this.#sessions.updateSessionById(sessionId, title);
  }

  async setSessionApprovalPolicy(
    sessionId: string,
    policy: ApprovalPolicy
  ): Promise<number> {
    return await this.#sessions.setSessionApprovalPolicy(sessionId, policy);
  }

  async setSessionAllowRules(
    sessionId: string,
    rules: readonly AllowRule[]
  ): Promise<number> {
    return await this.#sessions.setSessionAllowRules(sessionId, rules);
  }

  async addSessionAllowRule(
    sessionId: string,
    rule: AllowRule
  ): Promise<number> {
    return await this.#sessions.addSessionAllowRule(sessionId, rule);
  }

  async getBranchTurns(
    sessionId: string,
    options?: TurnBranchRead
  ): Promise<TurnRecord[]> {
    return await this.#reads.getBranchTurns(sessionId, options);
  }

  /**
   * The session that owns one turn of the branch.
   *
   * A Fork keeps no turns of its own, so a reader that needs the turn's bodies
   * asks this before it derives a path.
   */
  async resolveBranchSegments(
    sessionId: string
  ): Promise<{ sessionId: string; turnIds: string[] }[]> {
    return await this.#branch.resolveBranchSegments(sessionId);
  }

  async findTurnOwnerSessionId(
    sessionId: string,
    turnId: string
  ): Promise<string | null> {
    return await this.#branch.findTurnOwnerSessionId(sessionId, turnId);
  }

  async listTurnSteps(input: {
    sessionId: string;
    turnId: string;
    beforeStepSeq?: number;
    afterStepSeq?: number;
    limit?: number;
  }): Promise<TurnStepPage> {
    return await this.#reads.listTurnSteps(input);
  }

  async listTranscriptPage(input: {
    sessionId: string;
    beforeTurnId?: string;
    limit?: number;
    activeStreamId?: string;
    projection?: ViewProjection;
  }): Promise<TranscriptPage> {
    return await this.#reads.listTranscriptPage(input);
  }

  async listTurnSummaries(sessionId: string): Promise<TurnSummaryEntry[]> {
    return await this.#reads.listTurnSummaries(sessionId);
  }

  async listSessionEvents(input: {
    sessionId: string;
    afterSeq?: number;
    limit?: number;
  }): Promise<SessionEventRecord[]> {
    return await this.#events.listSessionEvents(input);
  }

  async appendSessionEvent(input: {
    sessionId: string;
    event: SessionEventInput;
  }): Promise<number> {
    return await this.#events.appendSessionEvent(input);
  }

  async appendAction(input: {
    sessionId: string;
    action: ActionPayload;
    at: number;
    turnId?: string;
    stepId?: string;
    runId?: string;
  }): Promise<number> {
    return await this.#events.appendAction(input);
  }

  async startRun(input: {
    sessionId: string;
    runId: string;
    trigger: RunTrigger;
    at: number;
    resume?: RunResume;
  }): Promise<void> {
    await this.#runs.startRun(input);
  }

  async endRun(input: {
    sessionId: string;
    runId: string;
    outcome: RunOutcome;
    at: number;
    failure?: string;
  }): Promise<void> {
    await this.#runs.endRun(input);
  }

  async listOpenRuns(sessionId: string): Promise<OpenRun[]> {
    return await this.#runs.listOpenRuns(sessionId);
  }

  async appendRecovery(input: {
    sessionId: string;
    runId: string;
    reason: string;
    settledTurnIds: string[];
    at: number;
  }): Promise<void> {
    await this.#runs.appendRecovery(input);
  }

  async modelHistoryStartTurnId(
    sessionId: string
  ): Promise<string | undefined> {
    return await this.#branch.modelHistoryStartTurnId(sessionId);
  }

  async rebuildTurns(sessionId: string): Promise<TurnRecord[]> {
    return await this.#turns.rebuildTurns(sessionId);
  }

  async saveTurn(
    turn: TurnWrite,
    options?: { head?: boolean }
  ): Promise<number> {
    return await this.#turns.saveTurn(turn, options);
  }

  async saveClaimedTurns(input: {
    sessionId: string;
    parentTurnId?: string | null;
    claims: readonly { inboxId: string; turn: TurnWrite }[];
    head?: boolean;
  }): Promise<readonly string[]> {
    return await this.#turns.saveClaimedTurns(input);
  }

  async setActiveStream(
    sessionId: string,
    streamId: string,
    options: StreamActivityOption
  ): Promise<number> {
    return await this.#sessions.setActiveStream(sessionId, streamId, options);
  }

  async clearActiveStream(
    sessionId: string,
    streamId: string,
    status: SessionEndStatus,
    options: StreamActivityOption
  ): Promise<number> {
    return await this.#lifecycle.clearActiveStream(
      sessionId,
      streamId,
      status,
      options
    );
  }

  async markSessionRead(sessionId: string): Promise<number> {
    return await this.#sessions.markSessionRead(sessionId);
  }

  async saveStep(step: StepWrite): Promise<number> {
    return await this.#steps.saveStep(step);
  }

  async listInboxItems(
    sessionId: string,
    options?: { deliverAt?: DeliverAt }
  ): Promise<InboxItem[]> {
    return await this.#inbox.listInboxItems(sessionId, options);
  }

  async insertInboxItem(input: EnqueueInboxInput): Promise<InboxItem> {
    return await this.#inbox.insertInboxItem(input);
  }

  async listPendingInboxSessionIds(): Promise<string[]> {
    return await this.#inbox.listPendingInboxSessionIds();
  }

  async deleteInboxItems(
    sessionId: string,
    ids?: readonly string[]
  ): Promise<number> {
    return await this.#inbox.deleteInboxItems(sessionId, ids);
  }

  async claimSteeringTurns(input: {
    sessionId: string;
    assistantTurn: AgentTurn<AgentToolSet>;
    streamId: string;
    messageIds: string[];
    settledAt: number;
  }): Promise<ClaimedSteeringTurn[]> {
    return await this.#inbox.claimSteeringTurns(input);
  }

  async beginTurn(input: { turn: TurnWrite }): Promise<void> {
    await this.#turns.beginTurn(input);
  }

  async updateTurn(
    sessionId: string,
    id: string,
    turn: AgentTurn,
    options: { stepIds?: ReadonlySet<string> } = {}
  ): Promise<number> {
    return await this.#turns.updateTurn(sessionId, id, turn, options);
  }

  async insertTimer(input: TimerInsert): Promise<Timer> {
    return await this.#timers.insertTimer(input);
  }

  async listTimers(sessionId: string): Promise<Timer[]> {
    return await this.#timers.listTimers(sessionId);
  }

  async cancelTimer(sessionId: string, id: string): Promise<boolean> {
    return await this.#timers.cancelTimer(sessionId, id);
  }

  async fireDueTimers(now: number): Promise<FiredTimer[]> {
    return await this.#timers.fireDueTimers(now);
  }

  async timerCounts(): Promise<TimerCounts> {
    return await this.#timers.timerCounts();
  }

  async recordOutboxItem(input: OutboxRecordInput): Promise<void> {
    await this.#outbox.recordOutboxItem(input);
  }

  async listOutboxCandidates(input: {
    since: number;
    before: number;
    limit: number;
  }): Promise<OutboxCandidate[]> {
    return await this.#outbox.listOutboxCandidates(input);
  }

  async markOutboxDelivered(
    ids: readonly string[],
    at: number
  ): Promise<number> {
    return await this.#outbox.markOutboxDelivered(ids, at);
  }

  async expireOutboxBefore(input: {
    deadline: number;
    now: number;
  }): Promise<number> {
    return await this.#outbox.expireOutboxBefore(input);
  }

  async expirePendingOutbox(at: number): Promise<number> {
    return await this.#outbox.expirePendingOutbox(at);
  }

  async pruneOutbox(deadline: number): Promise<number> {
    return await this.#outbox.pruneOutbox(deadline);
  }

  async countPendingOutbox(): Promise<number> {
    return await this.#outbox.countPendingOutbox();
  }

  async getTurnRecord(
    sessionId: string,
    turnId: string
  ): Promise<TurnRecord | null> {
    return await this.#outbox.getTurnRecord(sessionId, turnId);
  }
}
