import {
  addToolApprovalResponse,
  answeredPendingCalls,
  findToolApprovalRequests,
  findTurnWithoutToolResult,
  heldApprovalTurn,
  isNoticeInboxKind,
  USER_MESSAGE_INBOX_KIND,
} from "@workspace/agent-client";
import type {
  AgentTurn,
  AgentUserTurn,
  ApprovalPolicy,
  BackgroundJobItem,
  BackgroundTimerItem,
  InboxItem,
  InboxPayload,
  JobOutputStreamEvent,
  MemoryScopeRef,
  RunResume,
  RunTrigger,
  SessionBackgroundActivities,
  SessionCursor,
  SessionStreamEvent,
} from "@workspace/agent-client";
import type { ModelEffort } from "@workspace/shared/constants";
import { getErrorMessage } from "@workspace/shared/errors";
import type { ModelRef } from "@workspace/shared/model";

import { createSessionAgent } from "../agent-factory";
import type {
  SessionAssemblyPurpose,
  SessionHostConfig,
  SessionModel,
} from "../agent-factory";
import { AgentSession } from "../agent-session";
import type { Agent } from "../agents";
import type { ArtifactStorePort } from "../artifacts";
import { TaskTracker } from "../extensions/lifecycle";
import { resolveDeliverAt } from "../inbox/delivery";
import { InboxItemNotFoundError } from "../inbox/errors";
import { createNoticeWriter } from "../inbox/notice-writer";
import type { NoticeWriter } from "../inbox/notice-writer";
import type { SteeringSignal } from "../inbox/steering";
import { createSteeringSignal } from "../inbox/steering";
import { JobError } from "../jobs/error";
import { isTerminalJobStatus, toBackgroundJobItem } from "../jobs/registry";
import type { JobRegistry } from "../jobs/registry";
import { streamJobOutput as openJobOutputStream } from "../jobs/stream";
import type { InboxClaim } from "../kernel/run-types";
import { hasVisibleText } from "../outbox/text";
import type { OutboxRecorder } from "../outbox/types";
import { SessionEventRegistry } from "../session-events";
import type { RunHandle } from "../session-events";
import { isDirectlyRunnableKind } from "../storage";
import type {
  SessionEndStatus,
  TurnRecord,
  TurnStatus,
  TurnSummaryEntry,
} from "../storage";
import {
  INTERRUPTED_TURN_ERROR,
  recoverInterruptedRuns,
} from "../storage/recovery";
import type { RecoveryOutcome } from "../storage/recovery";
import { buildPromptTurn, subagentHostOf } from "../subagent/create";
import type {
  DelegatedAgentInput,
  SubagentHostRequest,
  SubagentHostResolution,
} from "../subagent/delegation";
import { SubagentSupervisor } from "../subagent/supervisor";
import type {
  ContinuationHost,
  SubagentApprovalAnswer,
  SubagentApprovalOutcome,
} from "../subagent/supervisor";
import { toBackgroundTimerItem } from "../timers/types";
import type { FiredTimer, TimerStore } from "../timers/types";
import type { AgentToolSet } from "../types";
import { generateSessionId } from "../utils/id-util";
import { AgentRunnerError } from "./errors";
import { cutsPendingWork } from "./fork-window";
import type {
  AgentRunnerLogger,
  AgentRunnerStore,
  CreateSessionInput,
  EnqueueInput,
  MemoryDreamOutcome,
  PauseReason,
  ResolveHostInput,
  ResumeInput,
  RunDreamingInput,
  RunnerStartReport,
  RunnerState,
  RunStart,
  StartedRun,
  StopOptions,
} from "./types";

/**
 * Turn endings that no run writes again.
 *
 * A fork hangs its whole history on one turn, so that turn must stay as it is.
 * Only these endings promise that.
 */
const SETTLED_TURN_STATUSES: ReadonlySet<TurnStatus> = new Set([
  "done",
  "aborted",
  "error",
]);

/** Map a run ending to the result a Dreaming pass reports. */
function dreamStatusOf(
  status: SessionEndStatus
): "done" | "failed" | "canceled" {
  if (status === "done" || status === "idle") {
    return "done";
  }
  if (status === "canceled" || status === "timed-out") {
    return "canceled";
  }
  return "failed";
}

/** The closing text of one assistant turn: its text parts, in order. */
function assistantTextOf(turn: AgentTurn<AgentToolSet>): string {
  if (turn.type !== "assistant") {
    return "";
  }

  const parts: string[] = [];
  for (const step of turn.content) {
    for (const part of step.content) {
      if (part.type === "text") {
        parts.push(part.text);
      }
    }
  }

  return parts.join("\n").trim();
}

/** Reduce one turn's usage to the three totals the history reports. */
function usageTotals(usage: {
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  totalTokens?: number | undefined;
}): { inputTokens: number; outputTokens: number; totalTokens: number } {
  const inputTokens = usage.inputTokens ?? 0;
  const outputTokens = usage.outputTokens ?? 0;

  return {
    inputTokens,
    outputTokens,
    totalTokens: usage.totalTokens ?? inputTokens + outputTokens,
  };
}

/**
 * The tool call an approval belongs to.
 *
 * The approval's own id names the question; the tool call id names the thing the
 * model asked to run, and a person's decision is recorded against that.
 */
function toolCallIdOfApproval(
  turns: readonly AgentTurn<AgentToolSet>[],
  approvalId: string
): string | undefined {
  for (const turn of turns) {
    for (const step of turn.content) {
      for (const part of step.content as readonly {
        type?: string;
        toolCallId?: string;
        approval?: { id?: string };
      }[]) {
        if (part.approval?.id === approvalId) {
          return part.toolCallId;
        }
      }
    }
  }

  return undefined;
}

export type AgentRunnerOptions = {
  store: AgentRunnerStore;
  /** Host resolver returning only host-owned facts; assembly stays in the runner. */
  resolveHost: (
    input: ResolveHostInput
  ) => SessionHostConfig | Promise<SessionHostConfig>;
  jobs?: JobRegistry;
  /** Process-wide timer store surface; omitted means timer tools do not register. */
  timers?: TimerStore;
  /** Records an outbox item when a run settles with visible text. */
  outbox?: OutboxRecorder;
  logger?: AgentRunnerLogger;
  /** Maximum number of subagents one parent session may run at once. */
  subagentLimit?: number;
  /** Wall-clock limit in milliseconds for a single subagent run; 0 disables it. */
  subagentTimeoutMs?: number;
  /** Clock for measuring subagent run age; defaults to Date.now. */
  now?: () => number;
  /** The host seam for a Delegated Bot; its contract lives on the supervisor. */
  resolveSubagentHost?: (
    request: SubagentHostRequest
  ) => Promise<SubagentHostResolution>;
  /** Read a Bot's display name and avatar for Activity rows and notices. */
  resolveDelegatedBotLabel?: (
    botId: string
  ) => Promise<{ name: string; avatarPath: string | null } | null>;
  /** Host-owned Artifact store port forwarded to subagent settlement notices. */
  artifacts?: ArtifactStorePort;
  /** Host notification before a manual compaction starts. */
  onPreCompact?: (sessionId: string) => void;
};

/** Outcome of starting a batch of inbox items. */
export type StartOutcome = StartedRun | "claimed" | "busy" | "failed";

/**
 * Resident driver of sessions in this process.
 *
 * Owns inbox scheduling, the per-session run lock, the reconnectable session
 * event stream, and session operations (create / resume / stop / compact /
 * fork / delete). Main sessions start only here; subagent runs are managed by
 * the runner's `SubagentSupervisor`.
 *
 * Instance-scoped rather than a process singleton: each runner holds its own
 * session event registry. Hosts must route a given session to one runner
 * instance.
 */
export class AgentRunner {
  readonly #store: AgentRunnerStore;
  readonly #resolveHost: (
    input: ResolveHostInput
  ) => SessionHostConfig | Promise<SessionHostConfig>;
  readonly #jobs: JobRegistry | undefined;
  readonly #timers: TimerStore | undefined;
  readonly #notifyingTimers: TimerStore | undefined;
  readonly #outbox: OutboxRecorder | undefined;
  readonly #logger: AgentRunnerLogger;
  readonly #events: SessionEventRegistry<AgentToolSet>;
  readonly #subagents: SubagentSupervisor;
  readonly #artifacts: ArtifactStorePort | undefined;
  readonly #onPreCompact: ((sessionId: string) => void) | undefined;
  readonly #unsubscribeJobs: (() => void) | undefined;

  /** Sessions waiting for the next microtask batch; the inbox itself is the queue. */
  readonly #wakeups = new Set<string>();
  /** Per-session steering signal notified when an item lands at a step boundary. */
  readonly #steering = new Map<string, SteeringSignal>();
  /** Last run payload per session so completion notices know which model to wake with. */
  readonly #lastPayload = new Map<string, InboxPayload>();
  /** Notice writer shared by the runner, every assembled agent, and host producers. */
  readonly #notices: NoticeWriter;
  /** Active per-session pump loops (tracks active loop, not a single run stream). */
  readonly #runs = new Map<string, Promise<void>>();
  /**
   * Background extension tasks of each session.
   *
   * A title generation outlives its run, so the runner keeps the tracker: a
   * delete or a shutdown must reach every task in the session subtree.
   */
  readonly #tasks = new Map<string, TaskTracker>();
  /** Sessions whose automatic queue advance is paused, with reason (in-memory only). */
  readonly #paused = new Map<string, PauseReason>();
  #scheduled = false;
  /** Shutting down: stop claiming new work while letting active runs finish. */
  #stopped = false;

  constructor(options: AgentRunnerOptions) {
    this.#store = options.store;
    this.#resolveHost = options.resolveHost;
    this.#jobs = options.jobs;
    this.#timers = options.timers;
    this.#outbox = options.outbox;
    this.#artifacts = options.artifacts;
    this.#onPreCompact = options.onPreCompact;
    this.#logger = options.logger ?? {
      warn: (message, error) => {
        console.warn(message, error);
      },
    };

    this.#events = new SessionEventRegistry<AgentToolSet>();
    this.#notifyingTimers =
      options.timers === undefined
        ? undefined
        : this.#wrapTimerStore(options.timers);
    this.#notices = createNoticeWriter({
      insert: (item) => this.#store.insertInboxItem(item),
      isBusy: (sessionId) => this.#liveRun(sessionId) !== undefined,
      payloadOf: (sessionId) => this.#lastPayload.get(sessionId),
      wake: (sessionId) => {
        this.wake(sessionId);
      },
      isStopped: () => this.#stopped,
      warn: (message, error) => {
        this.#logger.warn(message, error);
      },
    });
    this.#subagents = new SubagentSupervisor({
      store: this.#store,
      registry: this.#events,
      notices: this.#notices,
      steering: (sessionId) => this.steeringSignal(sessionId),
      ...(options.resolveSubagentHost === undefined
        ? {}
        : { resolveSubagentHost: options.resolveSubagentHost }),
      createDelegatedAgent: async (input: DelegatedAgentInput) =>
        await this.#buildDelegatedAgent(input),
      ...(options.resolveDelegatedBotLabel === undefined
        ? {}
        : { resolveDelegatedBotLabel: options.resolveDelegatedBotLabel }),
      ...(options.subagentLimit === undefined
        ? {}
        : { limit: options.subagentLimit }),
      ...(options.subagentTimeoutMs === undefined
        ? {}
        : { timeoutMs: options.subagentTimeoutMs }),
      ...(options.now === undefined ? {} : { now: options.now }),
      // A queued continuation assembles the parent session again from its
      // latest configuration, so a child turn picks up a removed MCP server.
      resolveContinuationHost: async (input) =>
        await this.#resolveContinuationHost(input),
      ...(options.jobs === undefined ? {} : { jobs: options.jobs }),
      ...(options.artifacts === undefined
        ? {}
        : { artifacts: options.artifacts }),
      warn: (message, error) => {
        this.#logger.warn(message, error);
      },
    });
    this.#unsubscribeJobs =
      options.jobs === undefined
        ? undefined
        : options.jobs.events.subscribe({ owners: "all" }, (event) => {
            if (event.type === "output") {
              return;
            }
            const { owner } = event.job;
            if (owner === undefined) {
              return;
            }
            if (event.type === "removed") {
              this.#events.broadcastActivity(owner, {
                kind: "job",
                action: "removed",
                id: event.job.id,
              });
              return;
            }
            this.#events.broadcastActivity(owner, {
              kind: "job",
              action: "upsert",
              item: toBackgroundJobItem(event.job),
            });
          });
  }

  /**
   * Recover interrupted runs from the prior process and wake sessions with queued items.
   *
   * Failures are reported without rejecting so startup is never blocked.
   */
  async start(): Promise<RunnerStartReport> {
    this.#stopped = false;
    const failures: RunnerStartReport["failures"] = [];

    let recovered: RecoveryOutcome[] = [];
    try {
      recovered = await recoverInterruptedRuns(this.#store);
    } catch (error) {
      failures.push(failureOf(error));
    }

    // An answered call whose run never started has no crash record to point at
    // it: the row is left at `wait_review` and the process that would have run it
    // is gone. Boot is the only thing left that can take the decision up.
    try {
      await this.#resumeAnsweredTurns(failures);
    } catch (error) {
      failures.push(failureOf(error));
    }

    let pending: string[] = [];
    try {
      pending = await this.#store.listPendingInboxSessionIds();
      pending = await this.#dropStaleNotices(pending);
    } catch (error) {
      failures.push(failureOf(error));
    }

    // Report recovered subagents after dropping stale notices from the prior
    // process so freshly written recovery notices stay queued and wake parents.
    try {
      await this.#subagents.reportRecovered(recovered);
    } catch (error) {
      failures.push(failureOf(error));
    }

    const woken: string[] = [];
    for (const sessionId of pending) {
      this.#paused.delete(sessionId);
      // `#ready` is the one place that decides whether this runner may start a
      // session. Waking one it cannot start reports a run that never happens.
      if (!(await this.#ready(sessionId))) {
        continue;
      }
      this.wake(sessionId);
      woken.push(sessionId);
    }

    return { recovered, woken, failures };
  }

  /**
   * Resume the turns a dead process left waiting on an answer.
   *
   * The answer is on a step of the head turn, and the run that resumes that turn
   * is what executes it: the turn is not opened again, so the call keeps its place
   * in the history. A head turn that holds no answer is still waiting for a
   * person, and stays untouched.
   */
  async #resumeAnsweredTurns(
    failures: RunnerStartReport["failures"]
  ): Promise<void> {
    for (const session of await this.#store.listSessionsHoldingAnAnswer()) {
      // A Subagent is advanced by its supervising call, so its answers go back
      // through the supervisor. A parent run is not needed: the child is
      // assembled again from the parent session's latest configuration.
      if (session.kind === "subagent") {
        try {
          await this.#subagents.resumeAnsweredChild(session.id);
        } catch (error) {
          failures.push({
            sessionId: session.id,
            error: getErrorMessage(error) ?? "unknown error",
          });
        }
        continue;
      }

      // A Side Session holds its own approvals, so boot recovers it exactly like
      // a `main` one.
      if (!isDirectlyRunnableKind(session.kind)) {
        continue;
      }

      // The payload is what a run needs to start. Without it nothing here can
      // rebuild one, and the row keeps the answer for the person's next message.
      const payload = session.lastPayload;
      if (!payload) {
        continue;
      }

      try {
        const branch = await this.#modelTurns(session.id);
        // The same rule the run uses to decide which turn it continues: the
        // head turn waits for review and holds an answered call.
        const head = heldApprovalTurn(branch.map((turn) => turn.content));
        if (!head) {
          continue;
        }

        const answers = answeredPendingCalls(head);
        if (answers.length === 0) {
          continue;
        }

        // The runs the dead process left open cannot report their own end, and
        // this run is not their successor: close the record before opening one.
        for (const run of await this.#store.listOpenRuns(session.id)) {
          await this.#store.appendRecovery({
            sessionId: session.id,
            runId: run.runId,
            reason: INTERRUPTED_TURN_ERROR,
            settledTurnIds: [],
            at: Date.now(),
          });
        }

        const effort = modelEffortOf(payload);
        const [firstAnswer] = answers;
        const started = await this.#startRun({
          sessionId: session.id,
          turns: AgentSession.toAgentTurns(branch),
          model: payload.model,
          approvalPolicy: session.approvalPolicy,
          botId: session.botId,
          trigger: "approval",
          ...(firstAnswer === undefined
            ? {}
            : {
                resume: {
                  turnId: head.id,
                  stepId: firstAnswer.stepId,
                  callIds: answers.map(({ part }) => part.toolCallId),
                },
              }),
          ...(effort === undefined ? {} : { effort }),
          ...(session.projectId === null
            ? {}
            : { projectId: session.projectId }),
        });

        await this.#rememberModel(session.id, {
          model: payload.model,
          ...(effort === undefined ? {} : { modelEffort: effort }),
          ...(session.projectId === null
            ? {}
            : { projectId: session.projectId }),
        });

        // Advance queued items once the resumed run settles, the same way an
        // answered approval does.
        void started.settled.then((status) => {
          if (this.#mayTakeNext(session.id, status)) {
            this.wake(session.id);
          }
        });

        this.#logger.warn(
          `[runner] resumed the answered call of ${session.id}`
        );
      } catch (error) {
        failures.push({
          sessionId: session.id,
          error: getErrorMessage(error) ?? "unknown error",
        });
      }
    }
  }

  /** Create a session row idempotently; soft-deleted rows count as missing. */
  async createSession(input: CreateSessionInput): Promise<void> {
    const existing = await this.#store.findSessionRow(input.sessionId);
    if (existing) {
      // Soft-deleted row: inserting would collide on PK and letting it pass would
      // revive a deleted session into an invisible run (ADR 0022).
      if (existing.deletedAt !== null) {
        throw new AgentRunnerError("SESSION_NOT_FOUND", {
          sessionId: input.sessionId,
        });
      }
      return;
    }

    await this.#store.saveSession({
      id: input.sessionId,
      title: input.title ?? "",
      metadata: input.metadata ?? {},
      ...(input.botId === undefined ? {} : { botId: input.botId }),
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      ...(input.approvalPolicy === undefined
        ? {}
        : { approvalPolicy: input.approvalPolicy }),
    });
  }

  /**
   * Delete a session and its subagent subtree.
   *
   * Store deletion runs first; in-memory per-session state is cleared only after
   * the store confirms removal (idempotent when absent or already deleted).
   */
  async delete(
    sessionId: string
  ): Promise<{ removed: boolean; sessionIds: string[] }> {
    const existing = await this.#store.findSessionRow(sessionId);
    if (!existing || existing.deletedAt !== null) {
      return { removed: false, sessionIds: [] };
    }

    this.#assertIdle(sessionId);
    // A Side Session is a full session with its own run. A host delete takes its
    // unpromoted Side Sessions with it, so none of them may be running now
    // (ADR 0059).
    await this.#assertSideSessionsIdle(sessionId);

    // Stop child subagents first so none write into rows about to be removed.
    await this.#subagents.stopChildren(sessionId);

    const subtree = await this.#store.listSessionSubtreeIds(sessionId);

    // A background task can still write a row after its run ended. Stop and
    // wait for every one of them before the delete, so nothing lands after it.
    for (const id of subtree) {
      await this.#tasks.get(id)?.cancelAll({ close: true });
    }

    if (this.#jobs) {
      for (const id of subtree) {
        await this.#jobs.disposeOwner(id);
      }
    }

    const result = await this.#store.deleteSession(sessionId, new Date());
    if (!result.removed) {
      return { removed: false, sessionIds: [] };
    }

    for (const id of result.sessionIds) {
      this.#events.forget(id);
      this.#paused.delete(id);
      this.#steering.delete(id);
      this.#lastPayload.delete(id);
      this.#notices.resetBudget(id);
      this.#wakeups.delete(id);
      this.#tasks.delete(id);
    }

    return result;
  }

  /** Enqueue an inbox item and wake the session; delivery boundary follows the live stream. */
  async enqueue(input: EnqueueInput): Promise<InboxItem> {
    const session = await this.#store.getSessionById(input.sessionId);
    if (!session) {
      throw new AgentRunnerError("SESSION_NOT_FOUND", {
        sessionId: input.sessionId,
      });
    }

    const running = this.#liveRun(input.sessionId);
    const deliverAt = resolveDeliverAt({
      mode: input.mode ?? "followup",
      running: running !== undefined,
      streamKind: running?.agent.streamKind,
    });

    const payload: InboxPayload = {
      model: input.model,
      ...(input.effort === undefined ? {} : { modelEffort: input.effort }),
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
    };

    const item = await this.#store.insertInboxItem({
      sessionId: input.sessionId,
      kind: USER_MESSAGE_INBOX_KIND,
      dedupeKey: input.dedupeKey ?? input.turn.id,
      deliverAt,
      content: input.turn,
      payload,
    });

    // A user message resets the notice-driven wake budget for this session.
    this.#notices.resetBudget(input.sessionId);
    this.#rememberPayload(input.sessionId, payload);

    if (item.deliverAt === "step-boundary") {
      this.steeringSignal(input.sessionId).notify();
    }

    this.#paused.delete(input.sessionId);
    this.wake(input.sessionId);

    return item;
  }

  /** Remember the latest run payload in memory; preserve projectId unless superseded. */
  #rememberPayload(sessionId: string, payload: InboxPayload): InboxPayload {
    const projectId =
      payload.projectId ?? this.#lastPayload.get(sessionId)?.projectId;
    const remembered: InboxPayload = {
      model: payload.model,
      ...(payload.modelEffort === undefined
        ? {}
        : { modelEffort: payload.modelEffort }),
      ...(projectId === undefined ? {} : { projectId }),
    };
    this.#lastPayload.set(sessionId, remembered);

    return remembered;
  }

  /**
   * Remember the configuration a run starts with, here and in the session row.
   *
   * The row is for the next process: a deferred item — a timer, or the notice a
   * crash leaves for its parent — has to wake a session this process never ran.
   * A failed write changes nothing about this run, so it is logged and dropped.
   */
  async #rememberModel(
    sessionId: string,
    payload: InboxPayload
  ): Promise<void> {
    const remembered = this.#rememberPayload(sessionId, payload);

    try {
      await this.#store.setLastPayload(sessionId, remembered);
    } catch (error) {
      this.#logger.warn(
        "[runner] failed to remember the payload this session ran with",
        error
      );
    }
  }

  /**
   * The notice writer this runner built.
   *
   * The host wires process-wide producers (the job registry, boot recovery) to
   * this same object; nothing else may build a second one.
   */
  get notices(): NoticeWriter {
    return this.#notices;
  }

  /**
   * Resume after tool approvals: write the responses back to their steps and
   * start a run when no unanswered approval requests remain.
   */
  async resume(input: ResumeInput): Promise<RunStart> {
    if (input.approvals.length === 0) {
      throw new Error("no approvals.");
    }

    const sessionRow = await this.#store.getSessionById(input.sessionId);
    if (!sessionRow) {
      throw new AgentRunnerError("SESSION_NOT_FOUND", {
        sessionId: input.sessionId,
      });
    }

    this.#assertIdle(input.sessionId);

    const previousMessages = await this.#modelTurns(
      input.sessionId,
      sessionRow.activeStreamId ?? undefined
    );
    const session = new AgentSession({
      turns: AgentSession.toAgentTurns(previousMessages),
    });

    const changedTurns = addToolApprovalResponse(
      session.turns,
      input.approvals
    );
    // Update only the steps that received answers so large tool results on
    // untouched steps are not rewritten.
    const stepIds = new Set(input.approvals.map((approval) => approval.stepId));
    for (const turn of changedTurns) {
      const changed = await this.#store.updateTurn(
        input.sessionId,
        turn.id,
        turn,
        {
          stepIds,
        }
      );
      // The turn that holds the question must belong to this session. A fork
      // reads the turns of the session it came from, so an answer written
      // through the fork would never reach the row that holds the question.
      if (changed === 0) {
        throw new AgentRunnerError("TURN_NOT_FOUND", {
          sessionId: input.sessionId,
          turnId: turn.id,
        });
      }
    }

    const toolParts = findToolApprovalRequests(session.turns);
    if (toolParts.length > 0) {
      return { status: "held", awaitingToolApprovals: toolParts.length };
    }

    this.#paused.delete(input.sessionId);
    await this.#rememberModel(input.sessionId, {
      model: input.model,
      ...(input.effort === undefined ? {} : { modelEffort: input.effort }),
    });

    const [firstApproval] = input.approvals;
    const decisions = input.approvals.map((approval) => ({
      callId:
        toolCallIdOfApproval(session.turns, approval.approvalId) ??
        approval.approvalId,
      decision: approval.approved ? ("approved" as const) : ("denied" as const),
    }));

    // One click is one action, even when it answers several calls of one step.
    if (decisions.length > 0 && firstApproval !== undefined) {
      await this.#store.appendAction({
        sessionId: input.sessionId,
        action: { kind: "approve", decisions },
        at: Date.now(),
        turnId: firstApproval.turnId,
        stepId: firstApproval.stepId,
      });
    }

    const started = await this.#startRun({
      sessionId: input.sessionId,
      turns: session.turns,
      model: input.model,
      // An approval answer continues the session that asked, so it keeps that session's policy.
      approvalPolicy: sessionRow.approvalPolicy,
      botId: sessionRow.botId,
      trigger: "approval",
      ...(firstApproval === undefined
        ? {}
        : {
            resume: {
              turnId: firstApproval.turnId,
              stepId: firstApproval.stepId,
              callIds: decisions.map((decision) => decision.callId),
            },
          }),
      ...(input.effort === undefined ? {} : { effort: input.effort }),
      ...(sessionRow.projectId === null
        ? {}
        : { projectId: sessionRow.projectId }),
    });

    // Advance queued items or pause on failure once the resumed run settles.
    void started.settled.then((status) => {
      if (this.#mayTakeNext(input.sessionId, status)) {
        this.wake(input.sessionId);
      }
    });

    return started;
  }

  /**
   * Schedule a wakeup without blocking or clearing pause state.
   *
   * Pause is lifted only by a new user message or an explicit `wakeAfterPause`.
   */
  wake(sessionId: string): void {
    if (this.#stopped) {
      return;
    }

    this.#wakeups.add(sessionId);
    this.#schedule();
  }

  /** Return the per-session steering signal, creating one if absent. */
  steeringSignal(sessionId: string): SteeringSignal {
    const existing = this.#steering.get(sessionId);
    if (existing !== undefined) {
      return existing;
    }
    const created = createSteeringSignal();
    this.#steering.set(sessionId, created);
    return created;
  }

  /** Clear pause state and wake the session when the user asks to continue. */
  wakeAfterPause(sessionId: string): void {
    this.#paused.delete(sessionId);
    this.wake(sessionId);
  }

  /** Long-lived session event stream spanning consecutive runs. */
  subscribe(
    sessionId: string,
    cursor?: SessionCursor
  ): ReadableStream<SessionStreamEvent<AgentToolSet>> {
    return this.#events.subscribe(sessionId, cursor);
  }

  /** Return all subagents, in-memory jobs, and pending timers owned by one session. */
  async listBackgroundActivities(
    sessionId: string
  ): Promise<SessionBackgroundActivities> {
    const subagents = await this.#subagents.listForSession(sessionId);
    const jobs: BackgroundJobItem[] =
      this.#jobs === undefined
        ? []
        : this.#jobs
            .list(sessionId)
            .filter((job) => job.owner === sessionId)
            .map((job) => toBackgroundJobItem(job))
            .toSorted(compareBackgroundJobs);
    let timers: BackgroundTimerItem[] = [];
    if (this.#timers !== undefined) {
      const pendingTimers = await this.#timers.listTimers(sessionId);
      timers = pendingTimers.map(toBackgroundTimerItem);
    }

    return { subagents, jobs, timers };
  }

  /** Silently stop one running child subagent of this session without waking the parent. */
  async stopSubagent(
    sessionId: string,
    subagentSessionId: string
  ): Promise<{ stopped: boolean }> {
    return await this.#subagents.stopOneByUser(sessionId, subagentSessionId);
  }

  /**
   * Answer the held Tool calls of one parked child subagent.
   *
   * The child continues only when every call of its held Step is answered. A
   * person's decision is written to the child's Transcript first, so a restart
   * between the two leaves nothing to guess.
   */
  async respondSubagentApproval(
    sessionId: string,
    subagentSessionId: string,
    approvals: readonly SubagentApprovalAnswer[]
  ): Promise<SubagentApprovalOutcome> {
    return await this.#subagents.respondApproval(
      sessionId,
      subagentSessionId,
      approvals
    );
  }

  /** Silently request cancellation of one running background job owned by this session. */
  killJob(
    sessionId: string,
    jobId: string
  ): { outcome: "requested" | "already-finished" } {
    if (this.#jobs === undefined) {
      throw new JobError(`No job with id "${jobId}".`, "JOB_NOT_FOUND");
    }
    const view = this.#jobs.get(jobId, sessionId);
    if (view.owner !== sessionId) {
      throw new JobError(`No job with id "${jobId}".`, "JOB_FOREIGN_SESSION");
    }
    const outcome = this.#jobs.kill(
      jobId,
      sessionId,
      "stopped by user",
      "human"
    );
    return { outcome };
  }

  /** Stream chronological observer output for one job starting from `fromByte`. */
  streamJobOutput(
    sessionId: string,
    jobId: string,
    fromByte = 0
  ): ReadableStream<JobOutputStreamEvent> {
    if (this.#jobs === undefined) {
      throw new JobError(`No job with id "${jobId}".`, "JOB_NOT_FOUND");
    }
    return openJobOutputStream(this.#jobs, sessionId, jobId, fromByte);
  }

  /** Silently delete one pending timer owned by this session without waking the session. */
  async cancelTimer(
    sessionId: string,
    timerId: string
  ): Promise<{ canceled: boolean }> {
    if (this.#notifyingTimers === undefined) {
      return { canceled: false };
    }
    const canceled = await this.#notifyingTimers.cancelTimer(
      sessionId,
      timerId
    );
    return { canceled };
  }

  /** Broadcast live updates after due timers fire and leave the pending set. */
  notifyTimersFired(fired: readonly FiredTimer[]): void {
    for (const timer of fired) {
      this.#events.broadcastActivity(timer.sessionId, {
        kind: "timer",
        action: "removed",
        id: timer.id,
      });
    }
  }

  /** Read-only check for whether a session has an active stream or queued run loop. */
  isSessionBusy(sessionId: string): boolean {
    if (this.#runs.has(sessionId) || this.#wakeups.has(sessionId)) {
      return true;
    }
    return this.#liveRun(sessionId) !== undefined;
  }

  /** Read-only snapshot of running loops, pending wakeups, and paused sessions. */
  state(): RunnerState {
    return {
      running: [...this.#runs.keys()],
      waiting: [...this.#wakeups],
      paused: [...this.#paused].map(([sessionId, reason]) => ({
        sessionId,
        reason,
      })),
    };
  }

  /**
   * Stop the live run of a session and clear stale `activeStreamId` markers.
   *
   * `options.subagents` decides whether child subagents stop with the run (`stop`,
   * default) or continue running (`keep`).
   */
  async stop(
    sessionId: string,
    options: StopOptions = {}
  ): Promise<{ aborted: boolean }> {
    const run = this.#liveRun(sessionId);
    let aborted = false;

    if (run === undefined) {
      const session = await this.#store.getSessionById(sessionId);
      if (session?.activeStreamId) {
        // Clearing a stale marker without a live stream is cleanup, not turn activity.
        await this.#store.clearActiveStream(
          sessionId,
          session.activeStreamId,
          "canceled",
          { recordActivity: false }
        );
      }
    } else {
      run.agent.abort();
      await run.whenFinished();
      await this.#store.clearActiveStream(sessionId, run.streamId, "canceled", {
        recordActivity: true,
      });
      aborted = true;
    }

    if (options.subagents !== "keep") {
      await this.#subagents.stopChildren(sessionId);
    }

    return { aborted };
  }

  /** Manually compact an idle session and wake the queue once compaction settles. */
  async compact(
    sessionId: string,
    input: { model: ModelRef; effort?: ModelEffort }
  ): Promise<{ activeStreamId: string }> {
    const session = await this.#store.getSessionById(sessionId);
    if (!session) {
      throw new AgentRunnerError("SESSION_NOT_FOUND", { sessionId });
    }

    // Compaction also refuses a persisted `activeStreamId` marker so it never
    // overwrites an unrecovered stream from another process before `start()`.
    if (this.#liveRun(sessionId) !== undefined || session.activeStreamId) {
      throw new AgentRunnerError("SESSION_BUSY", {
        sessionId,
        reason: "running",
      });
    }

    const branch = await this.#modelTurns(sessionId);
    const turns = AgentSession.toAgentTurns(branch);
    if (
      findTurnWithoutToolResult(turns) !== null ||
      findToolApprovalRequests(turns).length > 0
    ) {
      throw new AgentRunnerError("SESSION_BUSY", {
        sessionId,
        reason: "wait_review",
      });
    }

    const { agent, model } = await this.#assembleAgent({
      sessionId,
      turns,
      model: input.model,
      approvalPolicy: session.approvalPolicy,
      purpose: "compaction",
      botId: session.botId,
      ...(input.effort === undefined ? {} : { effort: input.effort }),
      ...(session.projectId === null ? {} : { projectId: session.projectId }),
    });

    const activeStreamId = generateSessionId();
    await this.#store.startRun({
      sessionId,
      runId: activeStreamId,
      trigger: "compaction",
      at: Date.now(),
    });
    // Write `activeStreamId` before starting the stream so a fast `onFinish`
    // compare-and-clear still matches this run.
    const previousStatus =
      session.status === "running" ? "error" : session.status;
    // Compaction is not a user/assistant turn, so it leaves activity and status untouched.
    await this.#store.setActiveStream(sessionId, activeStreamId, {
      recordActivity: false,
    });
    try {
      this.#onPreCompact?.(sessionId);
    } catch (error) {
      this.#logger.warn("[compaction] pre-compact host hook failed", error);
    }

    // `onFinish` can run before `agent.stream` resolves; it waits for the
    // handle so the agent is released before the run settles either way.
    const registration = pendingRun();
    let stream: Awaited<ReturnType<Agent["stream"]>>;
    try {
      stream = await agent.stream({
        turns,
        model,
        streamId: activeStreamId,
        signal: { type: "compaction", trigger: "manual" },
        onFinish: async () => {
          const run = await registration.promise;
          if (run !== undefined) {
            await this.#events.finishRun(run);
          }
          await this.#recordRunEnd({
            sessionId,
            runId: activeStreamId,
            outcome: "done",
          });
          await this.#store.clearActiveStream(
            sessionId,
            activeStreamId,
            previousStatus,
            { recordActivity: false }
          );
          this.wake(sessionId);
        },
      });
    } catch (error) {
      registration.cancel();
      await this.#recordRunEnd({
        sessionId,
        runId: activeStreamId,
        outcome: "failed",
        failure: getErrorMessage(error),
      });
      await this.#store.clearActiveStream(
        sessionId,
        activeStreamId,
        previousStatus,
        { recordActivity: false }
      );
      await agent.dispose();
      throw error;
    }

    registration.resolve(
      this.#events.registerRun(activeStreamId, agent, stream)
    );

    return { activeStreamId };
  }

  /**
   * Run one hidden Dreaming pass.
   *
   * The pass uses a `kind: "subagent"` session row removed before returning and
   * mounts only `CompactionExtension` and the host-supplied `MemoryExtension`
   * (`purpose: "memory-dreaming"`).
   */
  async runDreaming(input: RunDreamingInput): Promise<MemoryDreamOutcome> {
    const sessionId = generateSessionId();
    await this.#store.saveSession({
      id: sessionId,
      title: "Memory dreaming",
      kind: "subagent",
      botId: input.botId,
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      approvalPolicy: "edit",
    });

    let agent: Agent | undefined;
    let settled: SessionEndStatus = "error";
    let settle!: () => void;
    const finished = new Promise<void>((resolve) => {
      settle = resolve;
    });

    try {
      if (input.signal?.aborted === true) {
        return {
          sessionId,
          status: "canceled",
          text: "",
          usage: null,
          error: "canceled",
        };
      }

      const assembled = await this.#assembleAgent({
        sessionId,
        turns: [],
        model: input.model,
        ...(input.effort === undefined ? {} : { effort: input.effort }),
        botId: input.botId,
        ...(input.projectId === undefined
          ? {}
          : { projectId: input.projectId }),
        ...(input.memoryScopes === undefined
          ? {}
          : { memoryScopes: input.memoryScopes }),
        approvalPolicy: "edit",
        purpose: "memory-dreaming",
      });
      ({ agent } = assembled);

      const onAbort = (): void => {
        assembled.agent.abort();
      };
      input.signal?.addEventListener("abort", onAbort, { once: true });

      try {
        const stream = await assembled.agent.stream({
          turns: [buildPromptTurn(input.prompt)],
          model: assembled.model,
          streamId: generateSessionId(),
          signal: { type: "turn" },
          onFinish: (status) => {
            settled = status;
            settle();
            return Promise.resolve();
          },
        });

        const reader = stream.getReader();
        for (;;) {
          const { done } = await reader.read();
          if (done) {
            break;
          }
        }
        await finished;
      } finally {
        input.signal?.removeEventListener("abort", onAbort);
      }

      const branch = await this.#store.getBranchTurns(sessionId);
      const assistant = branch
        .map((record) => record.content)
        .findLast((turn) => turn.type === "assistant");
      const failure =
        assistant?.type === "assistant" && assistant.status === "error"
          ? assistant.error
          : undefined;
      const errorText =
        typeof failure === "string"
          ? failure
          : failure instanceof Error
            ? failure.message
            : "the pass failed";

      return {
        sessionId,
        status: dreamStatusOf(settled),
        text: assistant === undefined ? "" : assistantTextOf(assistant),
        usage:
          assistant?.usage === undefined ? null : usageTotals(assistant.usage),
        ...(settled === "error" ? { error: errorText } : {}),
      };
    } catch (error) {
      return {
        sessionId,
        status: "failed",
        text: "",
        usage: null,
        error: getErrorMessage(error),
      };
    } finally {
      try {
        await agent?.dispose();
      } catch (error) {
        this.#logger.warn(
          "[memory] failed to dispose the dreaming agent",
          error
        );
      }
      try {
        await this.#store.deleteSession(sessionId, new Date());
      } catch (error) {
        this.#logger.warn(
          "[memory] failed to remove the dreaming session",
          error
        );
      }
    }
  }

  /**
   * Fork a session from one settled assistant turn.
   *
   * The fork writes one session row and no turn. It points at the turn it came
   * from, and a read follows that pointer into the session that owns the turn.
   */
  async fork(
    sessionId: string,
    turnId?: string
  ): Promise<{ sessionId: string }> {
    const source = await this.#store.getSessionById(sessionId);
    if (!source) {
      throw new AgentRunnerError("SESSION_NOT_FOUND", { sessionId });
    }

    const branchTurns = await this.#store.listTurnSummaries(source.id);
    const pointIndex = turnId
      ? branchTurns.findIndex((turn) => turn.id === turnId)
      : branchTurns.length - 1;
    if (pointIndex < 0) {
      // A branch with no turn has nothing to fork. A turn the caller named and
      // this branch does not hold is a different answer.
      if (turnId === undefined) {
        throw new AgentRunnerError("NOTHING_TO_FORK");
      }
      throw new AgentRunnerError("TURN_NOT_FOUND", { sessionId, turnId });
    }

    const point = branchTurns[pointIndex]!;
    // The fork hands its whole history to the new session. A turn that is still
    // moving would move that history too, so only a settled answer can be one.
    if (
      point.type !== "assistant" ||
      !SETTLED_TURN_STATUSES.has(point.status)
    ) {
      throw new AgentRunnerError("TURN_NOT_FORKABLE", {
        sessionId,
        turnId: point.id,
      });
    }

    // A fork hands its whole history to the new session. A unit that this
    // branch started and never heard from keeps its report in the session that
    // started it, so the branch must not end between the two.
    if (cutsPendingWork(branchTurns.slice(0, pointIndex + 1))) {
      throw new AgentRunnerError("FORK_WOULD_CUT_PENDING_WORK", {
        sessionId,
        turnId: point.id,
      });
    }

    const newSessionId = generateSessionId();
    await this.#store.saveSession({
      id: newSessionId,
      title: `Fork: ${source.title}`,
      metadata: {},
      // The head is the fork point. It lives in the source session, and the
      // branch read follows it there.
      activeHeadId: point.id,
      forkedFromSessionId: source.id,
      // Keep the forked session under the source session's Bot and project so filtered lists stay consistent.
      botId: source.botId,
      projectId: source.projectId,
      // A fork continues the same posture: what the source session lets pass must not ask again in the branch.
      approvalPolicy: source.approvalPolicy,
      ...(source.allowRules && source.allowRules.length > 0
        ? { allowRules: source.allowRules }
        : {}),
    });

    if (this.#artifacts?.copyForFork) {
      const upToTurnIds = new Set(
        branchTurns.slice(0, pointIndex + 1).map((turn) => turn.id)
      );
      await this.#artifacts.copyForFork({
        sourceSessionId: source.id,
        targetSessionId: newSessionId,
        targetBotId: source.botId,
        upToTurnIds,
        forkedAt: point.createdAt.getTime(),
      });
    }

    return { sessionId: newSessionId };
  }

  /**
   * Start a Side Session under one host session.
   *
   * The new row is a full session: its own inbox, its own run, its own sandbox
   * key, and its own title. It inherits the host's settled transcript through a
   * fork pointer, so the copy costs one row (ADR 0049, ADR 0059). The host may be
   * running or hold background work: neither blocks the start, because the Side
   * Session reads settled history and does not wait on the host's run lock.
   *
   * A host with no settled assistant turn still starts one, with an empty
   * history, so the first Run never fails just because it has not settled.
   */
  async createSideSession(
    hostSessionId: string
  ): Promise<{ sessionId: string }> {
    const host = await this.#store.getSessionById(hostSessionId);
    if (!host) {
      throw new AgentRunnerError("SESSION_NOT_FOUND", {
        sessionId: hostSessionId,
      });
    }

    if (host.kind !== "main") {
      throw new AgentRunnerError("SESSION_NOT_RUNNABLE", {
        sessionId: hostSessionId,
        kind: host.kind,
      });
    }

    // The latest settled answer is the point that the side session continues
    // from. A turn that is still moving would move the history with it, so only
    // a settled answer counts. Work that the host started and has not heard from
    // does not block this: the side session reads the transcript, not the host's
    // activity.
    const summaries = await this.#store.listTurnSummaries(hostSessionId);
    let point: TurnSummaryEntry | undefined;
    for (let index = summaries.length - 1; index >= 0; index -= 1) {
      const turn = summaries[index]!;
      if (turn.type === "assistant" && SETTLED_TURN_STATUSES.has(turn.status)) {
        point = turn;
        break;
      }
    }

    const sessionId = generateSessionId();
    await this.#store.saveSession({
      id: sessionId,
      // The Title Extension writes the title after the first user turn. An empty
      // title is the state that asks for one.
      title: "",
      metadata: {},
      kind: "side",
      parentSessionId: host.id,
      // The head is the inherited answer. It lives in the host, and the branch
      // read follows the pointer there.
      ...(point === undefined
        ? {}
        : {
            activeHeadId: point.id,
            forkedFromSessionId: host.id,
          }),
      // A Side Session works with the host's Bot, project, and posture, so the
      // host's limits and directories apply without a second picker.
      botId: host.botId,
      projectId: host.projectId,
      approvalPolicy: host.approvalPolicy,
      ...(host.allowRules && host.allowRules.length > 0
        ? { allowRules: host.allowRules }
        : {}),
    });

    return { sessionId };
  }

  /**
   * Promote a Side Session to a top-level session, in place.
   *
   * No turn is copied: the row keeps its head and the session it forked from, so
   * the inherited transcript stays readable and the promoted session has an
   * independent life. A running Side Session may be promoted; the run is in no
   * way attached to its host.
   */
  async promoteSideSession(sessionId: string): Promise<{ sessionId: string }> {
    const session = await this.#store.getSessionById(sessionId);
    if (!session) {
      throw new AgentRunnerError("SESSION_NOT_FOUND", { sessionId });
    }

    // Only a Side Session has a host to leave. A `main` row is already what the
    // caller asked for, and a `subagent` row never becomes one.
    if (session.kind !== "side") {
      throw new AgentRunnerError("SESSION_NOT_SIDE", {
        sessionId,
        kind: session.kind,
      });
    }

    const promoted = await this.#store.promoteSession(sessionId);
    if (promoted === 0) {
      // Another window promoted or deleted the row between the read and the
      // write; the row now answers for itself.
      const current = await this.#store.getSessionById(sessionId);
      if (!current) {
        throw new AgentRunnerError("SESSION_NOT_FOUND", { sessionId });
      }
    }

    return { sessionId };
  }

  /**
   * Stop claiming runs, then drain subagents, live runs, and extension tasks, so
   * the caller can close the store without a write landing after it.
   */
  async shutdown(): Promise<void> {
    this.#stopped = true;
    this.#wakeups.clear();
    this.#unsubscribeJobs?.();
    await Promise.allSettled(this.#runs.values());
    this.#runs.clear();

    await this.#subagents.stopAll();
    await Promise.allSettled(
      this.#events.liveRuns().map((run) => run.whenFinished())
    );

    for (const tracker of this.#tasks.values()) {
      await tracker.cancelAll({ close: true });
    }
    this.#tasks.clear();
  }

  /**
   * Record a run's end, and keep the run's settlement from depending on it.
   *
   * The marker must clear even when the record cannot be written: a session
   * stuck in `running` is worse than a missing fact, and the next start
   * reports the unpaired run.
   */
  async #recordRunEnd(input: {
    sessionId: string;
    runId: string;
    outcome: "done" | "failed" | "canceled" | "superseded";
    failure?: string;
  }): Promise<void> {
    try {
      await this.#store.endRun({ ...input, at: Date.now() });
    } catch (error) {
      this.#logger.warn("[runner] failed to record the run end", error);
    }
  }

  /**
   * The branch a model-history read needs.
   *
   * The last compaction names the earliest turn the projection keeps, so a long
   * session does not read its whole history to answer one step. The projection
   * still owns the checkpoint; this method only bounds the read.
   */
  async #modelTurns(
    sessionId: string,
    activeStreamId?: string
  ): Promise<TurnRecord[]> {
    const fromTurnId = await this.#store.modelHistoryStartTurnId(sessionId);

    return await this.#store.getBranchTurns(sessionId, {
      ...(activeStreamId === undefined ? {} : { activeStreamId }),
      ...(fromTurnId === undefined ? {} : { fromTurnId }),
    });
  }

  /** Live (non-done) run for a session, or undefined when idle. */
  #liveRun(sessionId: string): RunHandle | undefined {
    return this.#events.liveRun(sessionId);
  }

  /** The tracker of one session; the first use creates it. */
  #taskTracker(sessionId: string): TaskTracker {
    const existing = this.#tasks.get(sessionId);
    if (existing !== undefined) {
      return existing;
    }

    const created = new TaskTracker();
    this.#tasks.set(sessionId, created);
    return created;
  }

  /**
   * Assemble the parent session again for a queued continuation.
   *
   * The child keeps its Approval Policy; the tools, MCP servers, skills, and
   * context come from the parent's latest configuration.
   */
  async #resolveContinuationHost(input: {
    parentSessionId: string;
    childSessionId: string;
  }): Promise<ContinuationHost | undefined> {
    const parent = await this.#store.getSessionById(input.parentSessionId);
    const child = await this.#store.getSessionById(input.childSessionId);
    const payload =
      parent?.lastPayload ?? this.#lastPayload.get(input.parentSessionId);

    if (parent === null || child === null || payload === undefined) {
      return undefined;
    }

    const effort = modelEffortOf(payload);
    const projectId = payload.projectId ?? parent.projectId ?? undefined;
    const { agent } = await this.#assembleAgent({
      sessionId: parent.id,
      // The host needs no turns; the child reads its own transcript.
      turns: [],
      model: payload.model,
      approvalPolicy: child.approvalPolicy,
      ...(effort === undefined ? {} : { effort }),
      ...(parent.botId === null ? {} : { botId: parent.botId }),
      ...(projectId === undefined ? {} : { projectId }),
    });

    const host = subagentHostOf(agent);
    const lease = agent.retain();
    // No run will ever use this agent, so the child is its only holder.
    await agent.dispose();

    return {
      host,
      release: async () => {
        await lease.release();
      },
    };
  }

  /** Reject when a session already has a live run (including compaction). */
  #assertIdle(sessionId: string): void {
    if (this.#liveRun(sessionId) !== undefined) {
      throw new AgentRunnerError("SESSION_BUSY", {
        sessionId,
        reason: "running",
      });
    }
  }

  /**
   * Refuse a host delete while one of its unpromoted Side Sessions is running.
   *
   * A row keeps `running` or `wait_review` in this process and in any other one,
   * so the check reads the row as well as the live registry: a Side Session that
   * another window holds must not be deleted under it.
   */
  async #assertSideSessionsIdle(hostSessionId: string): Promise<void> {
    for (const side of await this.#store.listSideSessions(hostSessionId)) {
      const busy =
        this.#liveRun(side.id) !== undefined ||
        side.activeStreamId !== null ||
        side.status === "running" ||
        side.status === "wait_review";

      if (busy) {
        throw new AgentRunnerError("SESSION_BUSY", {
          sessionId: side.id,
          reason: "running",
        });
      }
    }
  }

  /**
   * Build one Delegated Bot run through the single composition root.
   *
   * The supervisor gathers the child's facts and never imports this root: the
   * root imports the built-in extensions, and the delegation tools sit behind
   * them, so that import would close a cycle.
   */
  async #buildDelegatedAgent(input: DelegatedAgentInput): Promise<Agent> {
    return await createSessionAgent({
      ...input.host,
      sessionId: input.sessionId,
      name: input.name,
      role: "subagent",
      store: input.store,
      session: new AgentSession({ turns: input.turns }),
      model: input.model,
      approvalPolicy: input.approvalPolicy,
      isCurrentRun: input.isCurrentRun,
      ...(input.jobs === undefined ? {} : { jobs: input.jobs }),
      ...(input.steering === undefined ? {} : { steering: input.steering }),
      ...(input.notices === undefined ? {} : { notices: input.notices }),
    });
  }

  /** Resolve host facts and assemble a session agent with runner-owned internals. */
  async #assembleAgent(input: {
    sessionId: string;
    turns: AgentTurn<AgentToolSet>[];
    model: ModelRef;
    effort?: ModelEffort;
    botId?: string;
    projectId?: string;
    memoryScopes?: readonly MemoryScopeRef[];
    approvalPolicy: ApprovalPolicy;
    /** Defaults to a full turn; a compaction mounts only what a summary needs. */
    purpose?: SessionAssemblyPurpose;
  }): Promise<{ agent: Agent; model: ModelRef }> {
    const purpose = input.purpose ?? "turn";
    const host = await this.#resolveHost({
      sessionId: input.sessionId,
      model: input.model,
      purpose,
      ...(input.effort === undefined ? {} : { effort: input.effort }),
      ...(input.botId === undefined ? {} : { botId: input.botId }),
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      ...(input.memoryScopes === undefined
        ? {}
        : { memoryScopes: input.memoryScopes }),
    });

    const resolvedModel: SessionModel = host.model ?? {
      ref: input.model,
      ...(input.effort === undefined ? {} : { effort: input.effort }),
    };
    const botId = host.botId ?? input.botId;
    // Preserve an explicit host `projectId: undefined` (e.g. when a project was detached or removed).
    const projectId = Object.hasOwn(host, "projectId")
      ? host.projectId
      : input.projectId;

    const agent = await createSessionAgent({
      ...host,
      sessionId: input.sessionId,
      store: this.#store,
      session: new AgentSession({ turns: input.turns }),
      model: resolvedModel,
      approvalPolicy: input.approvalPolicy,
      purpose,
      // An offline Dreaming pass reads its own task prompt. The main
      // instructions speak about tools that the pass does not have.
      ...(purpose === "memory-dreaming" ? { instructions: "" } : {}),
      tasks: this.#taskTracker(input.sessionId),
      subagentFactory: (owner) => this.#subagents.forParent(owner),
      notices: this.#notices,
      signals: {
        broadcast: (pluginId, kind, payload) => {
          this.#events.broadcastExtensionSignal(
            input.sessionId,
            pluginId,
            kind,
            payload
          );
        },
      },
      steering: this.steeringSignal(input.sessionId),
      // The channel is the gate: a run that a newer one replaced must not write
      // facts that no reader can see.
      isCurrentRun: (streamId) => {
        const live = this.#events.liveRun(input.sessionId);
        return live === undefined || live.streamId === streamId;
      },
      ...(this.#jobs === undefined ? {} : { jobs: this.#jobs }),
      ...(this.#notifyingTimers === undefined
        ? {}
        : { timers: this.#notifyingTimers }),
      ...(botId === undefined ? {} : { botId }),
      ...(projectId === undefined ? {} : { projectId }),
    });

    return { agent, model: resolvedModel.ref };
  }

  /** Start a run from claimed inbox items for a main session. */
  async #startFromInbox({
    sessionId,
    items,
  }: {
    sessionId: string;
    items: readonly InboxItem[];
  }): Promise<StartedRun> {
    const latest = items.at(-1);
    if (!latest) {
      throw new Error("startFromInbox needs at least one item");
    }

    const session = await this.#store.getSessionById(sessionId);
    if (!session) {
      throw new AgentRunnerError("SESSION_NOT_FOUND", { sessionId });
    }
    if (!isDirectlyRunnableKind(session.kind)) {
      // A Subagent run is started by the call that supervises it, not the inbox.
      throw new AgentRunnerError("SESSION_NOT_RUNNABLE", {
        sessionId,
        kind: session.kind,
      });
    }

    this.#assertIdle(sessionId);

    const branch = await this.#modelTurns(
      sessionId,
      session.activeStreamId ?? undefined
    );

    const effort = modelEffortOf(latest.payload);
    const projectId =
      latest.payload.projectId ?? session.projectId ?? undefined;

    return await this.#startRun({
      sessionId,
      turns: AgentSession.toAgentTurns(branch),
      model: latest.payload.model,
      approvalPolicy: session.approvalPolicy,
      botId: session.botId,
      ...(effort === undefined ? {} : { effort }),
      ...(projectId === undefined ? {} : { projectId }),
      claims: items.map((item) => ({ inboxId: item.id, turn: item.content })),
    });
  }

  /** Start a turn run and return its stream id and settlement promise. */
  async #startRun(input: {
    sessionId: string;
    turns: AgentTurn<AgentToolSet>[];
    model: ModelRef;
    effort?: ModelEffort;
    botId?: string;
    projectId?: string;
    claims?: readonly InboxClaim[];
    approvalPolicy: ApprovalPolicy;
    trigger?: RunTrigger;
    resume?: RunResume;
  }): Promise<StartedRun> {
    const { sessionId, turns, claims } = input;
    const { agent, model } = await this.#assembleAgent({
      sessionId,
      turns,
      model: input.model,
      approvalPolicy: input.approvalPolicy,
      ...(input.effort === undefined ? {} : { effort: input.effort }),
      ...(input.botId === undefined ? {} : { botId: input.botId }),
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
    });

    const activeStreamId = generateSessionId();

    // The run's start lands before its events, so the timeline opens with it.
    // The registry's gate keeps a superseded run out of the record; this run is
    // the one that is current when it starts, so it records itself.
    await this.#store.startRun({
      sessionId,
      runId: activeStreamId,
      trigger: input.trigger ?? (claims === undefined ? "approval" : "inbox"),
      at: Date.now(),
      ...(input.resume === undefined ? {} : { resume: input.resume }),
    });

    let settleRun!: (status: SessionEndStatus) => void;
    const settled = new Promise<SessionEndStatus>((resolve) => {
      settleRun = resolve;
    });

    // `onFinish` can run before `agent.stream` resolves; it waits for the
    // handle so the agent is released before the run settles either way.
    const registration = pendingRun();
    let stream: Awaited<ReturnType<Agent["stream"]>>;
    let claimedTurnIds: readonly string[] = [];
    try {
      stream = await agent.stream({
        turns,
        model,
        streamId: activeStreamId,
        signal: { type: "turn" },
        ...(claims === undefined ? {} : { claims }),
        onClaimed: (turnIds) => {
          claimedTurnIds = turnIds;
        },
        onFinish: async (status, turn) => {
          try {
            const run = await registration.promise;
            if (run !== undefined) {
              await this.#events.finishRun(run);
            }
            await this.#recordRunEnd({
              sessionId,
              runId: activeStreamId,
              outcome:
                status === "error"
                  ? "failed"
                  : status === "canceled" || status === "timed-out"
                    ? "canceled"
                    : "done",
            });
            await this.#store.clearActiveStream(
              sessionId,
              activeStreamId,
              status,
              { recordActivity: true }
            );
            await this.#recordOutboxItem({ status, sessionId, turn });
          } finally {
            settleRun(status);
          }
        },
      });
    } catch (error) {
      registration.cancel();
      await this.#recordRunEnd({
        sessionId,
        runId: activeStreamId,
        outcome: "failed",
        failure: getErrorMessage(error),
      });
      await agent.dispose();
      throw error;
    }

    // Reorder claimed turns by `claimedTurnIds` so canceled items do not enter `run.start`.
    const claimed = claimedTurnIds.map((id) =>
      (claims ?? []).find((claim) => claim.turn.id === id)
    );
    const previous = this.#events.liveRun(sessionId);
    registration.resolve(
      this.#events.registerRun(
        activeStreamId,
        agent,
        stream,
        claimedTurnIds.length === 0
          ? {}
          : {
              turnIds: claimedTurnIds,
              turns: claimed
                .map((claim) => claim?.turn)
                .filter((turn): turn is AgentUserTurn => turn !== undefined),
            }
      )
    );
    // The run that was replaced cannot report its own end: the channel drops
    // it at the gate. Its successor writes the end, so an unpaired start keeps
    // exactly one meaning, a crash.
    if (previous !== undefined && previous.streamId !== activeStreamId) {
      await this.#recordRunEnd({
        sessionId,
        runId: previous.streamId,
        outcome: "superseded",
      });
    }
    await this.#store.setActiveStream(sessionId, activeStreamId, {
      recordActivity: true,
    });

    return { status: "running", activeStreamId, settled };
  }

  /** Record an outbox item when a run finishes cleanly with visible text. */
  async #recordOutboxItem(input: {
    status: SessionEndStatus;
    sessionId: string;
    turn: AgentTurn<AgentToolSet> | undefined;
  }): Promise<void> {
    if (this.#outbox === undefined || input.status !== "done") {
      return;
    }

    if (input.turn === undefined || !hasVisibleText(input.turn)) {
      return;
    }

    try {
      await this.#outbox.recordOutboxItem({
        sessionId: input.sessionId,
        turnId: input.turn.id,
      });
    } catch (error) {
      this.#logger.warn("[outbox] failed to record the settled turn", error);
    }
  }

  /** Drop completion notices left behind by a previous process. */
  async #dropStaleNotices(sessionIds: readonly string[]): Promise<string[]> {
    const remaining: string[] = [];
    for (const sessionId of sessionIds) {
      try {
        const items = await this.#store.listInboxItems(sessionId);
        const stale = items
          .filter((item) => isNoticeInboxKind(item.kind))
          .map((item) => item.id);
        if (stale.length > 0) {
          await this.#store.deleteInboxItems(sessionId, stale);
        }
        if (items.length > stale.length) {
          remaining.push(sessionId);
        }
      } catch (error: unknown) {
        this.#logger.warn("[runner] failed to clean up stale notices", error);
        remaining.push(sessionId);
      }
    }
    return remaining;
  }

  #schedule(): void {
    if (this.#scheduled) {
      return;
    }
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      this.#pump();
    });
  }

  /** Advance every woken session that is neither running nor paused. */
  #pump(): void {
    if (this.#stopped) {
      return;
    }

    for (const sessionId of this.#wakeups) {
      this.#wakeups.delete(sessionId);

      if (this.#runs.has(sessionId) || this.#paused.has(sessionId)) {
        continue;
      }

      const run = this.#runSession(sessionId).finally(() => {
        this.#runs.delete(sessionId);
        if (this.#wakeups.size > 0) {
          this.#schedule();
        }
      });
      this.#runs.set(sessionId, run);
    }
  }

  /**
   * One session's loop: claim a batch, run it, look again.
   *
   * Only `done` continues. `error`, `canceled`, and `timed-out` stop and keep the
   * reason. `wait_review` stops outright: the transcript holds a tool call with
   * no result, so the structure must not advance.
   */
  async #runSession(sessionId: string): Promise<void> {
    for (;;) {
      if (this.#stopped || !(await this.#ready(sessionId))) {
        return;
      }

      const items = await this.#store.listInboxItems(sessionId);
      if (items.length === 0) {
        return;
      }
      if (items.length > 1) {
        this.#logger.warn(
          `[runner] claiming ${items.length} pending items in one run for ${sessionId}`
        );
      }

      const started = await this.#start(sessionId, items);
      if (started === "claimed") {
        continue;
      }
      if (started === "busy" || started === "failed") {
        return;
      }

      if (!this.#mayTakeNext(sessionId, await started.settled)) {
        return;
      }
    }
  }

  /** Decide whether the runner may claim the next item after a run settles. */
  #mayTakeNext(sessionId: string, status: SessionEndStatus): boolean {
    if (status === "wait_review") {
      return false;
    }

    if (status === "done") {
      return true;
    }

    // A run stopped by its clock is still a stop, not a failure.
    this.#paused.set(
      sessionId,
      status === "canceled" || status === "timed-out" ? "canceled" : "error"
    );
    return false;
  }

  /** Check whether a session is eligible to start a run now. */
  async #ready(sessionId: string): Promise<boolean> {
    if (this.#paused.has(sessionId)) {
      return false;
    }

    const session = await this.#store.getSessionById(sessionId);
    if (!session || !isDirectlyRunnableKind(session.kind)) {
      return false;
    }
    if (session.status === "wait_review") {
      return false;
    }

    return this.#liveRun(sessionId) === undefined;
  }

  /** Start a batch of inbox items, pausing the session if start fails. */
  async #start(
    sessionId: string,
    items: readonly InboxItem[]
  ): Promise<StartOutcome> {
    const latest = items.at(-1);
    if (latest !== undefined) {
      await this.#rememberModel(sessionId, {
        model: latest.payload.model,
        ...(latest.payload.modelEffort === undefined
          ? {}
          : { modelEffort: latest.payload.modelEffort }),
        ...(latest.payload.projectId === undefined
          ? {}
          : { projectId: latest.payload.projectId }),
      });
    }
    try {
      return await this.#startFromInbox({ sessionId, items });
    } catch (error) {
      if (isClaimedElsewhere(error)) {
        return "claimed";
      }
      if (isBusy(error)) {
        return "busy";
      }

      this.#logger.warn("[runner] failed to start a run", error);
      this.#paused.set(sessionId, "error");
      // Notify subscribed clients that the run failed before a stream opened so
      // they leave the submitted state and show the failure.
      const streamId = this.#events.reportFailure(
        sessionId,
        getErrorMessage(error)
      );
      try {
        await this.#store.startRun({
          sessionId,
          runId: streamId,
          trigger: "host",
          at: Date.now(),
        });
      } catch (recordError) {
        this.#logger.warn(
          "[runner] failed to record the failed run",
          recordError
        );
      }
      await this.#recordRunEnd({
        sessionId,
        runId: streamId,
        outcome: "failed",
        failure: getErrorMessage(error),
      });
      return "failed";
    }
  }

  #wrapTimerStore(raw: TimerStore): TimerStore {
    return {
      insertTimer: async (input) => {
        const timer = await raw.insertTimer(input);
        this.#events.broadcastActivity(timer.sessionId, {
          kind: "timer",
          action: "upsert",
          item: toBackgroundTimerItem(timer),
        });
        return timer;
      },
      listTimers: async (sessionId) => await raw.listTimers(sessionId),
      cancelTimer: async (sessionId, id) => {
        const canceled = await raw.cancelTimer(sessionId, id);
        if (canceled) {
          this.#events.broadcastActivity(sessionId, {
            kind: "timer",
            action: "removed",
            id,
          });
        }
        return canceled;
      },
      fireDueTimers: async (now) => await raw.fireDueTimers(now),
      timerCounts: async () => await raw.timerCounts(),
    };
  }
}

/** Order running/stopping jobs first, then newest startedAt first. */
function compareBackgroundJobs(
  left: BackgroundJobItem,
  right: BackgroundJobItem
): number {
  const leftActive = isTerminalJobStatus(left.status) ? 1 : 0;
  const rightActive = isTerminalJobStatus(right.status) ? 1 : 0;
  if (leftActive !== rightActive) {
    return leftActive - rightActive;
  }
  if (left.startedAt !== right.startedAt) {
    return right.startedAt - left.startedAt;
  }
  return left.id.localeCompare(right.id);
}

/** The effort an inbox payload carries, or undefined when it names none. */
function modelEffortOf(payload: InboxPayload): ModelEffort | undefined {
  return typeof payload.modelEffort === "string"
    ? (payload.modelEffort as ModelEffort)
    : undefined;
}

export function createAgentRunner(options: AgentRunnerOptions): AgentRunner {
  return new AgentRunner(options);
}

/**
 * A promise for the run handle that settles before the handle exists.
 *
 * `onFinish` can run before `agent.stream` resolves. It waits on this promise
 * so the agent is released before the run settles; `cancel` settles it when the
 * stream never starts, so the wait cannot hang.
 */
function pendingRun(): {
  cancel: () => void;
  promise: Promise<RunHandle | undefined>;
  resolve: (run: RunHandle) => void;
} {
  let settle!: (run: RunHandle | undefined) => void;
  const promise = new Promise<RunHandle | undefined>((_resolve) => {
    settle = _resolve;
  });

  return {
    cancel: () => settle(undefined),
    promise,
    resolve: (run) => settle(run),
  };
}

function failureOf(error: unknown): { error: string } {
  return { error: getErrorMessage(error) ?? "unknown error" };
}

/** Whether a session already holds the active run lock. */
function isBusy(error: unknown): boolean {
  return error instanceof AgentRunnerError && error.code === "SESSION_BUSY";
}

/** Whether the inbox batch was already claimed by another caller. */
function isClaimedElsewhere(error: unknown): boolean {
  return error instanceof InboxItemNotFoundError;
}
