import type {
  ActionPayload,
  AgentToolSet,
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
  TurnRecord,
  TurnStepPage,
  TurnSummaryEntry,
  TurnWrite,
} from "@workspace/agent/store";
import type { Database, SessionInsertModel, SessionModel } from "@workspace/db";
import { session_table } from "@workspace/db";
import { and, eq, isNull } from "drizzle-orm";

import type {
  OutboxCandidate,
  OutboxStore as OutboxPort,
} from "../outbox/types";
import { InboxStore } from "./inbox-store";
import { OutboxStore } from "./outbox-store";
import { RunStore } from "./run-store";
import { SessionEventStore } from "./session-event-store";
import { SessionStore } from "./session-store";
import { StepStore } from "./step-store";
import { TimerStore } from "./timer-store";
import { TranscriptIndex } from "./transcript-index";
import { TurnBranch } from "./turn-branch";
import { TurnStore } from "./turn-store";

export { DEFAULT_SESSION_PAGE_SIZE } from "./session-store";
export { DEFAULT_SESSION_EVENT_PAGE_SIZE } from "./session-event-store";
export {
  DEFAULT_TURN_STEP_PAGE_SIZE,
  MAX_TURN_STEP_PAGE_SIZE,
} from "./step-store";
export { MAX_TRANSCRIPT_PAGE_SIZE } from "./turn-branch";

/**
 * The SQLite adapter of every port the server uses.
 *
 * Each method delegates to the unit that owns its concept. The unit opens the
 * transaction of its own rule, so this class holds no SQL and no transaction.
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
  readonly #transcripts: TranscriptIndex;
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
    this.#transcripts = new TranscriptIndex(db);
    this.#sessions = new SessionStore(db);
    this.#turns = new TurnStore(db, {
      onSettled: async (settled) => {
        await this.#transcripts.indexSettledTurn(settled);
      },
    });
    this.#branch = new TurnBranch(db);
    this.#steps = new StepStore(db, {
      resolveTurnOwner: (sessionId, turnId) =>
        this.#branch.findTurnOwnerSessionId(sessionId, turnId),
    });
    this.#events = new SessionEventStore(db);
    this.#inbox = new InboxStore(db);
    this.#outbox = new OutboxStore(db);
    this.#timers = new TimerStore(db);
    this.#runs = new RunStore(db);
  }

  /** The recall index, for the Bot Memory tools. */
  get transcripts(): TranscriptIndex {
    return this.#transcripts;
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
    const sessions = await this.#db
      .select({ id: session_table.id })
      .from(session_table)
      .where(
        and(eq(session_table.kind, "main"), isNull(session_table.deletedAt))
      );

    // One read tells which sessions already hold a row, so the loop does not
    // ask once per session: a large database must not pay a query per session.
    const indexedSessions = await this.#transcripts.indexedSessionIds();

    let indexed = 0;
    for (const session of sessions) {
      const hasRows = indexedSessions.has(session.id);
      if (hasRows && options.force !== true) {
        continue;
      }
      const turns: TurnRecord[] = await this.rebuildTurns(session.id);
      // A forced rebuild clears stale rows even when the log holds no turn.
      if (hasRows) {
        await this.#transcripts.removeSession(session.id);
      }
      if (turns.length === 0) {
        continue;
      }
      await this.#transcripts.indexSessionTurns(session.id, turns);
      indexed += 1;
    }

    return indexed;
  }

  async listSessions(input: {
    cursor?: string;
    limit?: number;
    direction?: "asc" | "desc";
    kind: SessionModel["kind"];
    projectId?: string;
    botId?: string;
  }): Promise<SessionModel[]> {
    return await this.#sessions.listSessions(input);
  }

  async findSessionByParentToolCall(input: {
    parentSessionId: string;
    toolCallId: string;
  }): Promise<SessionModel | null> {
    return await this.#sessions.findSessionByParentToolCall(input);
  }

  async findSessionBySubagentName(input: {
    parentSessionId: string;
    name: string;
  }): Promise<SessionModel | null> {
    return await this.#sessions.findSessionBySubagentName(input);
  }

  async listChildSessions(parentSessionId: string): Promise<SessionModel[]> {
    return await this.#sessions.listChildSessions(parentSessionId);
  }

  async listSideSessions(hostSessionId: string): Promise<SessionModel[]> {
    return await this.#sessions.listSideSessions(hostSessionId);
  }

  async promoteSession(sessionId: string): Promise<number> {
    return await this.#sessions.promoteSession(sessionId);
  }

  async listInterruptedSessions(): Promise<SessionModel[]> {
    return await this.#sessions.listInterruptedSessions();
  }

  async listSessionsHoldingAnAnswer(): Promise<SessionModel[]> {
    return await this.#sessions.listSessionsHoldingAnAnswer();
  }

  async saveSession(session: SessionInsertModel): Promise<boolean> {
    return await this.#sessions.saveSession(session);
  }

  async listSessionsByBotId(botId: string): Promise<SessionModel[]> {
    return await this.#sessions.listSessionsByBotId(botId);
  }

  async listSessionsByBotOrDelegateBotId(
    botId: string
  ): Promise<SessionModel[]> {
    return await this.#sessions.listSessionsByBotOrDelegateBotId(botId);
  }

  async liveSessionIdOf(botId: string): Promise<string | null> {
    return await this.#sessions.liveSessionIdOf(botId);
  }

  async listSessionsForConsolidation(input: {
    botId: string;
    after: number | null;
    cutoff: number;
  }): Promise<SessionModel[]> {
    return await this.#sessions.listSessionsForConsolidation(input);
  }

  async getSessionById(sessionId: string): Promise<SessionModel | null> {
    return await this.#sessions.getSessionById(sessionId);
  }

  async findSessionRow(sessionId: string): Promise<SessionModel | null> {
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

  async deleteSession(
    sessionId: string,
    deletedAt: Date
  ): Promise<{ removed: boolean; sessionIds: string[] }> {
    const result = await this.#sessions.deleteSession(sessionId, deletedAt);
    // A soft delete hides the sessions from every query, so their recall rows
    // would never be read again: drop them here instead of keeping the words.
    for (const removedId of result.sessionIds) {
      await this.#transcripts.removeSession(removedId);
    }

    return result;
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

  async getBranchTurns(
    sessionId: string,
    options?: { activeStreamId?: string; fromTurnId?: string }
  ): Promise<TurnRecord[]> {
    return await this.#branch.getBranchTurns(sessionId, options);
  }

  /**
   * The session that owns one turn of the branch.
   *
   * A Fork keeps no turns of its own, so a reader that needs the turn's bodies
   * asks this before it derives a path.
   */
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
    return await this.#steps.listTurnSteps(input);
  }

  async listTranscriptPage(input: {
    sessionId: string;
    beforeTurnId?: string;
    limit?: number;
    activeStreamId?: string;
  }): Promise<TranscriptPage> {
    return await this.#branch.listTranscriptPage(input);
  }

  async listTurnSummaries(sessionId: string): Promise<TurnSummaryEntry[]> {
    return await this.#branch.listTurnSummaries(sessionId);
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
    return await this.#sessions.clearActiveStream(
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
