import {
  AgentTurnAssembler,
  applyStepSummaryDelta,
  findToolApprovalRequests,
  formatSessionCursor,
  isAgentToolPart,
  parseRunProgressSnapshot,
  RUN_PROGRESS_PLUGIN_ID,
  RUN_PROGRESS_SIGNAL_KIND,
  SUBAGENT_NOTICE_STEP_SOURCE,
  summarizeSteps,
} from "@workspace/agent-client";
import type {
  AgentStep,
  AgentStreamEvent,
  AgentToolSet,
  AgentTurn,
  AgentUserTurn,
  AllowRuleScope,
  ApprovalPolicy,
  BackgroundActivityEvent,
  BranchMetrics,
  InboxItem,
  JobOutputStreamEvent,
  JSONObject,
  JSONValue,
  NumberedStep,
  RunProgressSnapshot,
  SessionBackgroundActivities,
  SessionCursor,
  SessionStatus,
  SessionStreamEvent,
  SubagentApprovalAnswer,
  SubagentApprovalOutcome,
  TextStreamToolApprovalResponseEvent,
  TranscriptPage,
  TranscriptTurnItem,
  TurnStepPage,
  TurnSummary,
  ViewProjection,
} from "@workspace/agent-client";
import type { ModelRef } from "@workspace/shared/model";
import { nanoid } from "nanoid";
import throttle from "throttleit";

import {
  applyBackgroundActivityEvent,
  emptyBackgroundActivities,
} from "./background-activity";

/** Handoff mode when submitting a turn during an active Run. */
export type SubmitMode = "steering" | "followup";

/**
 * What a Stop does to the subagents a session started.
 *
 * Absent means the default: the stop takes them with it. `keepSubagents` ends
 * only this run, and the children report when they finish.
 */
export type StopOptions = {
  readonly keepSubagents?: boolean;
};

/** Typed host configuration sent with a turn submission or approval response. */
export type SubmitPayload = {
  readonly model: ModelRef;
  readonly modelEffort?: string;
  readonly botId?: string;
  readonly projectId?: string | null;
  readonly computerId?: string;
  readonly approvalPolicy?: ApprovalPolicy;
};

export type SubmitOptions = {
  readonly turn: AgentUserTurn;
  /** Meaningful only while a run is active; idle submits go directly. */
  readonly mode?: SubmitMode;
  readonly payload: SubmitPayload;
};

/** Input payload passed to `applyToolApprovalAnswer` from another surface. */
export type ApplyToolApprovalAnswerInput = {
  readonly approvalId: string;
  readonly approved: boolean;
  readonly reason?: string;
  readonly allowRuleScope?: AllowRuleScope;
};

export type AddToolApprovalResponseOptions = {
  /**
   * The id of the `approval` on the part being answered — the approval's own
   * id, not the tool call's.
   */
  readonly approvalId: string;
  /** Whether the call may run. */
  readonly approved: boolean;
  /** Why it was answered this way, recorded with the answer. */
  readonly reason?: string;
  /** Optional scope to persist a server-suggested Allow Rule. */
  readonly allowRuleScope?: AllowRuleScope;
  /**
   * Opaque, JSON-serializable data to keep with the answer.
   */
  readonly data?: JSONObject;
  readonly payload: SubmitPayload;
  readonly abortSignal?: AbortSignal;
};

export type SendSessionInput = {
  readonly sessionId: string;
  readonly turns: AgentTurn<AgentToolSet>[];
  readonly abortSignal: AbortSignal;
  readonly approvals?: TextStreamToolApprovalResponseEvent[];
  readonly payload: SubmitPayload;
};

/** Client port for a session's durable Inbox. */
export type InboxTransport = {
  list: (input: { sessionId: string }) => Promise<InboxItem[]>;
  enqueue: (input: {
    sessionId: string;
    dedupeKey: string;
    mode: SubmitMode;
    turn: AgentUserTurn;
    model: ModelRef;
    modelEffort?: string;
    projectId?: string;
  }) => Promise<{ item: InboxItem }>;
  cancel: (input: { sessionId: string; itemId: string }) => Promise<unknown>;
  clear: (input: { sessionId: string }) => Promise<unknown>;
};

/** Optional write operations for interactive sessions; omitted on read-only views. */
export type SessionWriteTransport = {
  send: (input: SendSessionInput) => Promise<unknown>;
  resume: (input: { sessionId: string }) => Promise<unknown>;
  continueInterrupted: (input: {
    sessionId: string;
    model?: ModelRef;
    modelEffort?: string;
  }) => Promise<unknown>;
  stop: (input: { sessionId: string } & StopOptions) => Promise<unknown>;
  inbox: InboxTransport;
};

/**
 * One held Tool call of one Subagent, as a surface asks for it to be answered.
 *
 * Every approval surface names the same three facts, so a surface passes this
 * value and no layer repeats its fields.
 */
export type SubagentApprovalRequest = {
  subagentSessionId: string;
  /** The question's own id, as the pending list gave it. */
  approvalId: string;
  approved: boolean;
  /** The note a refusal carries; it reaches the child model. */
  reason?: string;
  /** Optional scope to persist a server-suggested Allow Rule on the parent or project/Bot. */
  allowRuleScope?: AllowRuleScope;
};

/**
 * Client port for the background activities of one session.
 *
 * The aggregate read is one call; the live updates arrive on the session event
 * stream. A control is silent: it stops, kills, or cancels one unit without
 * writing a completion notice into the session.
 */
export type BackgroundActivityTransport = {
  list: (input: { sessionId: string }) => Promise<SessionBackgroundActivities>;
  stopSubagent: (input: {
    sessionId: string;
    subagentSessionId: string;
  }) => Promise<{ stopped: boolean }>;
  /** Answer one held Tool call of a Subagent of this session. */
  respondSubagentApproval: (input: {
    sessionId: string;
    subagentSessionId: string;
    approvals: SubagentApprovalAnswer[];
  }) => Promise<SubagentApprovalOutcome>;
  killJob: (input: { sessionId: string; jobId: string }) => Promise<{
    outcome: "requested" | "already-finished";
  }>;
  cancelTimer: (input: {
    sessionId: string;
    timerId: string;
  }) => Promise<{ canceled: boolean }>;
  openJobOutput: (input: {
    sessionId: string;
    jobId: string;
    fromByte?: number;
    abortSignal: AbortSignal;
  }) => Promise<ReadableStream<JobOutputStreamEvent> | undefined>;
};

/**
 * Transport port for a session client.
 *
 * Read capabilities (`loadTranscript`, `loadTurnSteps`, `openEvents`) enforce
 * initial transcript hydration before opening the Session Event Stream and
 * on-demand pagination of older turns or step chains. Write capabilities are
 * grouped as an optional bundle; omitting `write` makes the client read-only
 * (for Subagent View).
 */
export type SessionTransport = {
  loadTranscript: (input: {
    sessionId: string;
    beforeTurnId?: string;
    limit?: number;
    projection?: ViewProjection;
  }) => Promise<TranscriptPage>;
  loadTurnSteps: (input: {
    sessionId: string;
    turnId: string;
    beforeStepSeq?: number;
    afterStepSeq?: number;
    limit?: number;
  }) => Promise<TurnStepPage>;
  getSessionStatus?: (input: {
    sessionId: string;
  }) => Promise<SessionStatus | undefined>;
  openEvents: (input: {
    sessionId: string;
    since?: string;
    abortSignal: AbortSignal;
  }) => Promise<ReadableStream<SessionStreamEvent<AgentToolSet>> | undefined>;
  /** The background activities of the session; omitted where the view cannot reach them. */
  activities?: BackgroundActivityTransport;
  write?: SessionWriteTransport;
};

export type TurnStepsState = {
  readonly steps: readonly NumberedStep[];
  readonly loaded: boolean;
  readonly hasMore: boolean;
  readonly nextBeforeStepSeq?: number;
  readonly loading: boolean;
  readonly error?: Error;
};

export type SessionClientStatus = "submitted" | "streaming" | "ready" | "error";

export type CreateSessionClientOptions = {
  id: string;
  transport: SessionTransport;
  /**
   * Whether to hydrate initial turns via `transport.loadTranscript` on `start()`.
   * Defaults to `true`; pass `false` for an unsaved draft session.
   */
  hydrate?: boolean;
  /**
   * Minimum gap in milliseconds between `turns` snapshots published while a
   * response streams, defaulting to `200`. `0` publishes every event.
   */
  throttleMs?: number;
  /** Optional read-time View Projection applied to transcript queries. */
  projection?: ViewProjection;
  /** Called for every stream event as it arrives, before folding into turns. */
  emit?: (event: AgentStreamEvent<AgentToolSet>) => void;
};

export type SessionClient = {
  subscribe: (onStoreChange: () => void) => () => void;
  getTurns: () => AgentTurn<AgentToolSet>[];
  getTurnSummaries: () => Readonly<Record<string, TurnSummary>>;
  /**
   * The totals of the turns that sit older than the loaded ones.
   *
   * `undefined` means every turn is loaded. A reader adds this prefix to what
   * it holds, so a session total stays exact across pages and forks.
   */
  getUnloadedMetrics: () => BranchMetrics | undefined;
  getSubagentStatuses: () => Readonly<Record<string, SessionStatus>>;
  getTurnSteps: () => Readonly<Record<string, TurnStepsState>>;
  hasMoreTurns: () => boolean;
  isLoadingOlderTurns: () => boolean;
  getStatus: () => SessionClientStatus;
  getError: () => Error | undefined;
  getInbox: () => InboxItem[];
  /** The last background activity snapshot, or `undefined` before the first read. */
  getActivities: () => SessionBackgroundActivities | undefined;
  /** The latest active Run Progress snapshot, or `undefined` when idle or settled. */
  getRunProgress: () => RunProgressSnapshot | undefined;
  /** Whether the aggregate read finished, so an empty panel means "nothing is running". */
  hasLoadedActivities: () => boolean;
  refreshActivities: () => Promise<void>;
  stopSubagent: (subagentSessionId: string) => Promise<{ stopped: boolean }>;
  /**
   * Answer one held Tool call of a Subagent, from this session.
   *
   * The child keeps its own run; this call only carries the decision and reads
   * the activity snapshot again, so both approval surfaces converge.
   */
  respondSubagentApproval: (
    input: SubagentApprovalRequest
  ) => Promise<SubagentApprovalOutcome>;
  /**
   * Read the first page of the record again and replace the loaded turns.
   *
   * A read-only record has no write of its own. When another surface answers a
   * held call, or a step that closed, this is how the record catches up without
   * waiting for a new Run stream.
   */
  reloadTranscript: () => Promise<void>;
  /** Current read-time View Projection applied when loading transcript pages. */
  getProjection: () => ViewProjection | undefined;
  /** Switch read-time View Projection and reload settled transcript pages. */
  setProjection: (projection?: ViewProjection) => Promise<void>;
  /**
   * Write an answer another surface already sent into this session's turns.
   *
   * A read-only record cannot send its own answer. When a person decides from
   * the parent session's approval bar or from the Subagent View's own controls,
   * this keeps the loaded turns in step without waiting for a new Run stream.
   */
  applyToolApprovalAnswer: (input: ApplyToolApprovalAnswerInput) => void;
  killJob: (jobId: string) => Promise<{
    outcome: "requested" | "already-finished";
  }>;
  cancelTimer: (timerId: string) => Promise<{ canceled: boolean }>;
  openJobOutput: (input: {
    jobId: string;
    fromByte?: number;
    abortSignal: AbortSignal;
  }) => Promise<ReadableStream<JobOutputStreamEvent> | undefined>;
  isHydrated: () => boolean;
  /** Whether the current status came from an ended Run stream. */
  hasRunEnded: () => boolean;
  loadOlderTurns: () => Promise<void>;
  loadTurnSteps: (turnId: string) => Promise<void>;
  submit: (options: SubmitOptions) => Promise<void>;
  sendPending: () => Promise<void>;
  continueInterrupted: (options?: {
    model?: ModelRef;
    modelEffort?: string;
  }) => Promise<void>;
  cancelPending: (itemId: string) => Promise<void>;
  clearPending: () => Promise<void>;
  addToolApprovalResponse: (
    options: AddToolApprovalResponseOptions
  ) => Promise<void>;
  stop: (options?: StopOptions) => Promise<void>;
  /** Subscribe to transient `extension` signals on this session stream. */
  onExtensionSignal: (
    pluginId: string,
    kind: string,
    handler: (payload: JSONValue) => void
  ) => () => void;
  start: () => void;
  destroy: () => void;
};

type ToolApprovalTarget = {
  turnId: string;
  stepId: string;
  toolCallId: string;
};

type SendTurnsOptions = {
  turns: AgentTurn<AgentToolSet>[];
  abortSignal: AbortSignal;
  payload: SubmitPayload;
  approvals?: TextStreamToolApprovalResponseEvent[];
  expectRun: boolean;
  onRejected?: (error: unknown) => void;
};

type HydratedTurnTracker = {
  summary: TurnSummary;
  stepSeqById: Map<string, number>;
  snapshotsById: Map<string, AgentStep<AgentToolSet>>;
  nextStepSeq: number;
};

const RECONNECT_DELAYS_MS = [1000, 2000, 4000];

/**
 * How many live activity events to hold while the aggregate read is in flight.
 *
 * A lost event is repaired by the next read, so the bound only protects memory
 * against a flood: 100 updates are far more than one second of real work.
 */
const MAX_QUEUED_ACTIVITY_EVENTS = 100;

const toError = (cause: unknown): Error =>
  cause instanceof Error ? cause : new Error(String(cause));

const isSessionNotFound = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  (error as { code?: unknown }).code === "SESSION_NOT_FOUND";

/** Hydrate one wire `TranscriptTurnItem` into an `AgentTurn` shell with surfaced steps. */
export function hydrateTranscriptTurn(
  item: TranscriptTurnItem
): AgentTurn<AgentToolSet> {
  const { detail } = item;

  return {
    id: item.id,
    type: item.type,
    createdAt: item.createdAt,
    status: item.status,
    ...(item.completedAt === undefined
      ? {}
      : { completedAt: item.completedAt }),
    ...(detail.usage === undefined ? {} : { usage: detail.usage }),
    ...(detail.performance === undefined
      ? {}
      : { performance: detail.performance }),
    ...(detail.contextTokens === undefined
      ? {}
      : { contextTokens: detail.contextTokens }),
    ...(detail.finishReason === undefined
      ? {}
      : { finishReason: detail.finishReason }),
    ...(detail.rawFinishReason === undefined
      ? {}
      : { rawFinishReason: detail.rawFinishReason }),
    ...(detail.providerMetadata === undefined
      ? {}
      : { providerMetadata: detail.providerMetadata }),
    ...(item.status === "error" && detail.error !== undefined
      ? { error: detail.error }
      : {}),
    ...(item.status === "aborted" && detail.abortReason !== undefined
      ? { abortReason: detail.abortReason }
      : {}),
    ...(item.status === "interrupted" && detail.interruptReason !== undefined
      ? {
          interruptReason: detail.interruptReason,
          ...(detail.interruptDetail === undefined
            ? {}
            : { interruptDetail: detail.interruptDetail }),
        }
      : {}),
    ...(detail.extensions === undefined
      ? {}
      : { extensions: detail.extensions }),
    content: item.surfacedSteps.map((entry) => entry.step),
  } as AgentTurn<AgentToolSet>;
}

/** Whether a hydrated turn already contains every step and needs no step-page fetch. */
function isHydratedTurnComplete(item: TranscriptTurnItem): boolean {
  if (item.type !== "assistant") {
    return true;
  }
  if (item.status === "streaming" && item.surfacedSteps.length === 0) {
    return true;
  }
  return item.summary.stepCount <= item.surfacedSteps.length;
}

/** Collect every started subagent session id visible on a list of turns. */
function collectStartedSubagentIds(
  turns: readonly AgentTurn<AgentToolSet>[]
): string[] {
  const ids: string[] = [];
  for (const turn of turns) {
    if (turn.type !== "assistant") {
      continue;
    }
    for (const step of turn.content) {
      for (const part of step.content) {
        if (
          part.type === "tool-create-subagent" &&
          part.state === "output-available"
        ) {
          const subId = (
            part.output as { metadata?: { sessionId?: unknown } } | undefined
          )?.metadata?.sessionId;
          if (typeof subId === "string" && subId.length > 0) {
            ids.push(subId);
          }
        }
      }
    }
  }
  return ids;
}

/** Check whether a user turn carries a settled subagent notice. */
function hasSubagentNotice(turn: AgentUserTurn | undefined): boolean {
  return (
    turn?.content.some((step) => step.source === SUBAGENT_NOTICE_STEP_SOURCE) ??
    false
  );
}

/**
 * Finds the held tool call an approval answer addresses.
 */
const findToolApprovalTarget = (
  turns: readonly AgentTurn<AgentToolSet>[],
  approvalId: string
): ToolApprovalTarget | undefined => {
  for (const turn of turns) {
    if (turn.type !== "assistant") {
      continue;
    }

    for (const step of turn.content) {
      for (const part of step.content) {
        if (
          isAgentToolPart(part) &&
          part.state === "approval-requested" &&
          part.approval.id === approvalId
        ) {
          return {
            turnId: turn.id,
            stepId: step.id,
            toolCallId: part.toolCallId,
          };
        }
      }
    }
  }

  return undefined;
};

/**
 * React-free session client managing paginated transcript hydration, per-turn
 * step-chain pagination, Session Event Stream reconnects, turn assembly, inbox
 * queueing, live subagent statuses, and tool approval replies.
 *
 * Construction performs zero I/O; callers begin network activity via `start()`
 * and tear it down via `destroy()`.
 */
export function createSessionClient({
  id,
  transport,
  hydrate = true,
  throttleMs = 200,
  projection,
  emit,
}: CreateSessionClientOptions): SessionClient {
  const listeners = new Set<() => void>();
  const signalListeners = new Map<string, Set<(payload: JSONValue) => void>>();

  let currentTurns: AgentTurn<AgentToolSet>[] = [];
  let prependedTurns: AgentTurn<AgentToolSet>[] = [];
  let turnSummaries: Record<string, TurnSummary> = {};
  let subagentStatuses: Record<string, SessionStatus> = {};
  let turnSteps: Record<string, TurnStepsState> = {};
  const hydratedTrackers = new Map<string, HydratedTurnTracker>();

  let hasMoreTurns = false;
  let nextBeforeTurnId: string | undefined;
  let unloadedMetrics: BranchMetrics | undefined;
  let loadingOlderTurns = false;

  let hydrated = !hydrate;
  let status: SessionClientStatus = "ready";
  let runEnded = false;
  let currentError: Error | undefined;
  let hydrationSeq = 0;
  let activeHydration: number | null = null;
  let connection: AbortController | null = null;
  let cursor: SessionCursor | undefined;
  let disposed = true;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let runStreamId: string | undefined;
  let assembler: AgentTurnAssembler<AgentToolSet> | null = null;
  const pendingTurns = new Map<string, AgentUserTurn>();
  const optimisticTurnIds = new Set<string>();
  let inbox: InboxItem[] = [];
  let inboxRevision = 0;
  let enqueueChain: Promise<void> = Promise.resolve();

  // Background activities are read once, then kept current by transient
  // `activity` events. An event that arrives while the read is in flight is
  // queued and folded into the answer, because the read may have started
  // before that change landed on the server.
  let activities: SessionBackgroundActivities | undefined;
  let activitiesLoaded = false;
  let runProgress: RunProgressSnapshot | undefined;
  let runProgressRevision = 0;
  let sessionEstablished = hydrate;
  let activityRefreshSeq = 0;
  let activityRefreshInFlight: Promise<void> | undefined;
  const queuedActivityEvents: BackgroundActivityEvent[] = [];

  const notify = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };

  const subscribe = (onStoreChange: () => void): (() => void) => {
    listeners.add(onStoreChange);

    return () => {
      listeners.delete(onStoreChange);
    };
  };

  const onExtensionSignal = (
    pluginId: string,
    kind: string,
    handler: (payload: JSONValue) => void
  ): (() => void) => {
    const key = `${pluginId}\u0000${kind}`;
    const bucket = signalListeners.get(key) ?? new Set();
    bucket.add(handler);
    signalListeners.set(key, bucket);

    return () => {
      bucket.delete(handler);
      if (bucket.size === 0) {
        signalListeners.delete(key);
      }
    };
  };

  const getTurns = (): AgentTurn<AgentToolSet>[] => currentTurns;
  const getTurnSummaries = (): Readonly<Record<string, TurnSummary>> =>
    turnSummaries;
  const getUnloadedMetrics = (): BranchMetrics | undefined => unloadedMetrics;
  const getSubagentStatuses = (): Readonly<Record<string, SessionStatus>> =>
    subagentStatuses;
  const getTurnSteps = (): Readonly<Record<string, TurnStepsState>> =>
    turnSteps;
  const getHasMoreTurns = (): boolean => hasMoreTurns;
  const getIsLoadingOlderTurns = (): boolean => loadingOlderTurns;
  const getStatus = (): SessionClientStatus => status;
  const getError = (): Error | undefined => currentError;
  const getInbox = (): InboxItem[] => inbox;
  const isHydrated = (): boolean => hydrated;
  const hasRunEnded = (): boolean => runEnded;

  const isBusy = (): boolean =>
    status === "submitted" || status === "streaming";

  const getActivities = (): SessionBackgroundActivities | undefined =>
    activities;
  const getRunProgress = (): RunProgressSnapshot | undefined => runProgress;
  const hasLoadedActivities = (): boolean => activitiesLoaded;

  /** A queued event applies on top of the answer of the read in flight. */
  const drainQueuedActivityEvents = (
    snapshot: SessionBackgroundActivities
  ): SessionBackgroundActivities => {
    let next = snapshot;

    for (const event of queuedActivityEvents.splice(0)) {
      next = applyBackgroundActivityEvent(next, event);
    }

    return next;
  };

  const applyActivity = (event: BackgroundActivityEvent): void => {
    if (activityRefreshInFlight !== undefined) {
      if (queuedActivityEvents.length === MAX_QUEUED_ACTIVITY_EVENTS) {
        queuedActivityEvents.shift();
      }

      queuedActivityEvents.push(event);
      return;
    }

    // A failed read leaves no snapshot. The first live event still paints what
    // is happening now, instead of waiting for the next connection.
    activities ??= emptyBackgroundActivities();
    activitiesLoaded = true;
    activities = applyBackgroundActivityEvent(activities, event);
    notify();
  };

  /**
   * Read the aggregate snapshot and fold in the events that arrived meanwhile.
   *
   * The client runs this once per new stream connection, because `activity`
   * events are transient: a reconnect, or a server restart, has no replay for
   * them and the read is the reconciliation. A concurrent call joins the read
   * in flight instead of starting a second one.
   */
  const refreshActivities = async (): Promise<void> => {
    const api = transport.activities;

    if (api === undefined || !sessionEstablished) {
      return;
    }

    if (activityRefreshInFlight !== undefined) {
      await activityRefreshInFlight;
      return;
    }

    const seq = ++activityRefreshSeq;
    const task = (async () => {
      try {
        const snapshot = await api.list({ sessionId: id });

        if (disposed || seq !== activityRefreshSeq) {
          return;
        }

        activities = drainQueuedActivityEvents(snapshot);
        activitiesLoaded = true;
      } catch {
        // A draft session has no row to read, and a read that raced a restart
        // is not worth a toast. Keep what is on screen, apply what arrived
        // meanwhile, and let the next connection read again.
        if (disposed || seq !== activityRefreshSeq) {
          return;
        }

        if (activities === undefined) {
          queuedActivityEvents.length = 0;
        } else {
          activities = drainQueuedActivityEvents(activities);
        }

        activitiesLoaded = true;
      } finally {
        if (seq === activityRefreshSeq) {
          activityRefreshInFlight = undefined;
        }

        if (!disposed) {
          notify();
        }
      }
    })();

    activityRefreshInFlight = task;
    await task;
  };

  const activitiesTransport = (): BackgroundActivityTransport => {
    const api = transport.activities;

    if (api === undefined) {
      throw new Error("This session has no background activity.");
    }

    return api;
  };

  // A control is an ordinary request; the snapshot it wakes is the answer. The
  // read after it keeps the panel right even if the broadcast is lost.
  const stopSubagent = async (
    subagentSessionId: string
  ): Promise<{ stopped: boolean }> => {
    const result = await activitiesTransport().stopSubagent({
      sessionId: id,
      subagentSessionId,
    });

    await refreshActivities();
    return result;
  };

  /**
   * Answer one held Tool call of a Subagent of this session.
   *
   * A control is an ordinary request; the snapshot it wakes is the answer. The
   * read after it keeps both approval surfaces right even if the broadcast is
   * lost.
   */
  const respondSubagentApproval = async ({
    subagentSessionId,
    approvalId,
    approved,
    reason,
    allowRuleScope,
  }: SubagentApprovalRequest): Promise<SubagentApprovalOutcome> => {
    const result = await activitiesTransport().respondSubagentApproval({
      approvals: [
        {
          approvalId,
          approved,
          ...(reason === undefined ? {} : { reason }),
          ...(allowRuleScope === undefined ? {} : { allowRuleScope }),
        },
      ],
      sessionId: id,
      subagentSessionId,
    });

    await refreshActivities();
    return result;
  };

  const killJob = async (
    jobId: string
  ): Promise<{ outcome: "requested" | "already-finished" }> => {
    const result = await activitiesTransport().killJob({
      sessionId: id,
      jobId,
    });

    await refreshActivities();
    return result;
  };

  const cancelTimer = async (
    timerId: string
  ): Promise<{ canceled: boolean }> => {
    const result = await activitiesTransport().cancelTimer({
      sessionId: id,
      timerId,
    });

    await refreshActivities();
    return result;
  };

  const openJobOutput = async ({
    jobId,
    fromByte,
    abortSignal,
  }: {
    jobId: string;
    fromByte?: number;
    abortSignal: AbortSignal;
  }): Promise<ReadableStream<JobOutputStreamEvent> | undefined> =>
    await activitiesTransport().openJobOutput({
      sessionId: id,
      jobId,
      ...(fromByte === undefined ? {} : { fromByte }),
      abortSignal,
    });

  const registerHydratedItems = (
    items: readonly TranscriptTurnItem[],
    incomingStatuses: Readonly<Record<string, SessionStatus>>
  ): void => {
    const nextSummaries = { ...turnSummaries };
    const nextTurnSteps = { ...turnSteps };

    for (const item of items) {
      if (item.type !== "assistant") {
        continue;
      }

      nextSummaries[item.id] = item.summary;

      if (isHydratedTurnComplete(item)) {
        continue;
      }

      const stepSeqById = new Map<string, number>();
      const snapshotsById = new Map<string, AgentStep<AgentToolSet>>();
      let maxSeq = -1;
      for (const entry of item.surfacedSteps) {
        stepSeqById.set(entry.step.id, entry.stepSeq);
        snapshotsById.set(entry.step.id, structuredClone(entry.step));
        maxSeq = Math.max(maxSeq, entry.stepSeq);
      }

      hydratedTrackers.set(item.id, {
        summary: item.summary,
        stepSeqById,
        snapshotsById,
        nextStepSeq: Math.max(item.summary.stepCount, maxSeq + 1),
      });

      if (nextTurnSteps[item.id] === undefined) {
        nextTurnSteps[item.id] = {
          steps: [],
          loaded: false,
          hasMore: true,
          loading: false,
        };
      }
    }

    turnSummaries = nextSummaries;
    turnSteps = nextTurnSteps;

    if (Object.keys(incomingStatuses).length > 0) {
      subagentStatuses = { ...subagentStatuses, ...incomingStatuses };
    }
  };

  /**
   * Recompute turn summaries for live turns and merge newly started subagent
   * statuses without discarding collapsed history on partial hydrated turns.
   */
  const syncLiveSummariesAndSubagents = (
    turns: readonly AgentTurn<AgentToolSet>[]
  ): void => {
    let summariesChanged = false;
    const nextSummaries = { ...turnSummaries };

    for (const turn of turns) {
      if (turn.type !== "assistant") {
        continue;
      }

      const tracker = hydratedTrackers.get(turn.id);
      if (!tracker) {
        const nextSummary = summarizeSteps(turn.content);
        if (nextSummaries[turn.id] !== nextSummary) {
          nextSummaries[turn.id] = nextSummary;
          summariesChanged = true;
        }
        continue;
      }

      let updated = tracker.summary;
      for (const step of turn.content) {
        const prev = tracker.snapshotsById.get(step.id);
        let seq = tracker.stepSeqById.get(step.id);
        if (seq === undefined) {
          seq = tracker.nextStepSeq;
          tracker.nextStepSeq += 1;
          tracker.stepSeqById.set(step.id, seq);
        }
        updated = applyStepSummaryDelta(updated, seq, prev, step);
        tracker.snapshotsById.set(step.id, structuredClone(step));
      }

      if (updated !== tracker.summary) {
        tracker.summary = updated;
        nextSummaries[turn.id] = updated;
        summariesChanged = true;
      }
    }

    if (summariesChanged) {
      turnSummaries = nextSummaries;
    }

    const startedIds = collectStartedSubagentIds(turns);
    if (startedIds.length > 0) {
      let statusesChanged = false;
      const nextStatuses = { ...subagentStatuses };
      for (const subId of startedIds) {
        if (nextStatuses[subId] === undefined) {
          nextStatuses[subId] = "running";
          statusesChanged = true;
        }
      }
      if (statusesChanged) {
        subagentStatuses = nextStatuses;
      }
    }
  };

  const syncLoadedTurnSteps = (
    turnId: string,
    updatedSteps: readonly AgentStep<AgentToolSet>[]
  ): void => {
    const existing = turnSteps[turnId];
    if (!existing || existing.steps.length === 0) {
      return;
    }
    const byId = new Map(updatedSteps.map((step) => [step.id, step]));
    let changed = false;
    const nextSteps = existing.steps.map((entry) => {
      const replacement = byId.get(entry.step.id);
      if (replacement !== undefined) {
        changed = true;
        return { ...entry, step: structuredClone(replacement) };
      }
      return entry;
    });
    if (changed) {
      turnSteps = {
        ...turnSteps,
        [turnId]: { ...existing, steps: nextSteps },
      };
    }
  };

  const refreshSubagentStatuses = async (): Promise<void> => {
    const getStatusFn = transport.getSessionStatus;
    if (!getStatusFn || disposed) {
      return;
    }

    const activeIds = Object.entries(subagentStatuses)
      .filter(([, value]) => value === "running" || value === "wait_review")
      .map(([subId]) => subId);

    if (activeIds.length === 0) {
      return;
    }

    const updates = await Promise.all(
      activeIds.map(async (subId) => {
        try {
          const next = await getStatusFn({ sessionId: subId });
          return next === undefined ? null : ([subId, next] as const);
        } catch {
          return null;
        }
      })
    );

    if (disposed) {
      return;
    }

    let changed = false;
    const nextStatuses = { ...subagentStatuses };
    for (const pair of updates) {
      if (!pair) {
        continue;
      }
      const [subId, nextStatus] = pair;
      if (nextStatuses[subId] !== nextStatus) {
        nextStatuses[subId] = nextStatus;
        changed = true;
      }
    }

    if (changed) {
      subagentStatuses = nextStatuses;
      notify();
    }
  };

  const snapshotChangedTurns = (
    turns: readonly AgentTurn<AgentToolSet>[]
  ): AgentTurn<AgentToolSet>[] => {
    const changed = assembler?.changedTurns;
    if (!changed || changed.length === 0) {
      return [...turns];
    }
    // `AgentTurnAssembler` mutates active turns and their `content` arrays in place.
    // Returning shallow copies ensures React sees fresh references on each commit.
    const changedIds = new Set(changed.map((turn) => turn.id));
    return turns.map((turn) =>
      changedIds.has(turn.id)
        ? ({ ...turn, content: [...turn.content] } as AgentTurn<AgentToolSet>)
        : turn
    );
  };

  const buildCombinedTurns = (
    assemblerTurns: readonly AgentTurn<AgentToolSet>[]
  ): AgentTurn<AgentToolSet>[] => {
    const snapshotted = snapshotChangedTurns(assemblerTurns);
    if (prependedTurns.length === 0) {
      return snapshotted;
    }
    const assemblerIds = new Set(snapshotted.map((turn) => turn.id));
    const uniquePrepended = prependedTurns.filter(
      (turn) => !assemblerIds.has(turn.id)
    );
    return [...uniquePrepended, ...snapshotted];
  };

  const commit = (): void => {
    if (assembler) {
      currentTurns = buildCombinedTurns(assembler.turns);
      syncLiveSummariesAndSubagents(currentTurns);
    }
    notify();
  };

  const publish: () => void =
    throttleMs > 0
      ? throttle((): void => {
          if (runStreamId !== undefined) {
            commit();
          }
        }, throttleMs)
      : commit;

  const bumpInbox = (): void => {
    inboxRevision += 1;
  };

  const refreshInbox = async (): Promise<void> => {
    const { write } = transport;
    if (!write || disposed) {
      return;
    }

    const revision = inboxRevision;

    try {
      const items = await write.inbox.list({ sessionId: id });
      if (disposed || revision !== inboxRevision) {
        return;
      }
      if (status === "submitted" && optimisticTurnIds.size > 0) {
        // Keep the optimistic turn in the transcript only until `run.start` or failure settles it.
        inbox = items.filter((item) => !optimisticTurnIds.has(item.content.id));
      } else {
        if (runStreamId === undefined && optimisticTurnIds.size > 0) {
          // If an early stop left the inbox item in the inbox, remove the optimistic turn so it does not render twice.
          const reconciledIds = new Set<string>();
          for (const item of items) {
            if (optimisticTurnIds.has(item.content.id)) {
              optimisticTurnIds.delete(item.content.id);
              reconciledIds.add(item.content.id);
            }
          }
          if (reconciledIds.size > 0) {
            currentTurns = currentTurns.filter(
              (turn) => !reconciledIds.has(turn.id)
            );
          }
        }
        inbox = items;
      }
      notify();
    } catch {
      // Transient inbox read failure will retry on the next settle or user action.
    }
  };

  const addInboxItem = (item: InboxItem): void => {
    const adopted = currentTurns.some((turn) => turn.id === item.content.id);
    if (adopted || inbox.some((entry) => entry.id === item.id)) {
      return;
    }

    bumpInbox();
    inbox = [...inbox, item].toSorted((left, right) => left.seq - right.seq);
    notify();
  };

  const removeInboxItem = (itemId: string): void => {
    if (!inbox.some((item) => item.id === itemId)) {
      return;
    }

    bumpInbox();
    inbox = inbox.filter((item) => item.id !== itemId);
    notify();
  };

  const settleRun = (failure: Error | undefined, fromRunEnd = false): void => {
    const hadStream = runStreamId !== undefined;
    if (!hadStream && status !== "submitted") {
      if (runProgress !== undefined) {
        runProgress = undefined;
        runProgressRevision = 0;
        notify();
      }
      return;
    }

    runStreamId = undefined;
    runProgress = undefined;
    runProgressRevision = 0;
    if (hadStream) {
      assembler?.settle(failure ? "error" : "aborted");
      if (assembler) {
        currentTurns = buildCombinedTurns(assembler.turns);
        syncLiveSummariesAndSubagents(currentTurns);
      }
    }
    prependedTurns = [];
    if (failure !== undefined && optimisticTurnIds.size > 0) {
      currentTurns = currentTurns.filter(
        (turn) => !optimisticTurnIds.has(turn.id)
      );
      optimisticTurnIds.clear();
    }
    assembler = null;
    currentError = failure;
    runEnded = fromRunEnd;
    status = failure ? "error" : "ready";
    notify();

    void refreshInbox();
    void refreshSubagentStatuses();
  };

  const adoptTurn = (
    turnId: string,
    turn?: AgentUserTurn
  ): AgentUserTurn | undefined => {
    const sent = pendingTurns.get(turnId);
    pendingTurns.delete(turnId);

    const item = inbox.find((entry) => entry.content.id === turnId);
    if (item) {
      removeInboxItem(item.id);
    }

    return sent ?? item?.content ?? turn;
  };

  const startRun = (event: {
    streamId: string;
    turnIds?: readonly string[];
    turns?: readonly AgentUserTurn[];
  }): void => {
    if (event.streamId === runStreamId) {
      return;
    }

    let noticeArrived = false;
    const adopted: AgentUserTurn[] = [];
    for (const turnId of event.turnIds ?? []) {
      optimisticTurnIds.delete(turnId);
      const turn = adoptTurn(
        turnId,
        event.turns?.find((entry) => entry.id === turnId)
      );
      if (hasSubagentNotice(turn)) {
        noticeArrived = true;
      }
      if (
        turn !== undefined &&
        !currentTurns.some((existing) => existing.id === turn.id)
      ) {
        adopted.push(turn);
      }
    }

    prependedTurns = [];
    assembler = new AgentTurnAssembler<AgentToolSet>({
      turns: [...currentTurns, ...adopted],
    });

    runStreamId = event.streamId;
    runProgress = undefined;
    runProgressRevision = 0;
    currentError = undefined;
    runEnded = false;
    status = "streaming";
    commit();

    if (noticeArrived) {
      void refreshSubagentStatuses();
    }
  };

  const handleStreamEvent = async (
    event: SessionStreamEvent<AgentToolSet>
  ): Promise<void> => {
    if (event.type === "ready") {
      if (cursor !== undefined && cursor.epoch !== event.epoch) {
        settleRun(undefined);
      }

      cursor = { epoch: event.epoch, seq: event.seq };
      // `activity` events are transient: this connection is the moment to
      // reconcile them with the aggregate read.
      void refreshActivities();
      return;
    }

    cursor = {
      epoch: cursor?.epoch ?? "",
      seq: Math.max(cursor?.seq ?? 0, event.seq),
    };

    if (event.type === "run.start") {
      startRun(event);
      return;
    }

    if (event.type === "run.end") {
      if (event.streamId === runStreamId) {
        settleRun(
          event.failure === undefined ? undefined : new Error(event.failure),
          true
        );
      }
      return;
    }

    if (event.type === "activity") {
      applyActivity(event.activity);
      return;
    }

    if (event.type === "extension") {
      if (
        event.pluginId === RUN_PROGRESS_PLUGIN_ID &&
        event.kind === RUN_PROGRESS_SIGNAL_KIND
      ) {
        const parsed = parseRunProgressSnapshot(event.payload);
        if (parsed !== undefined) {
          if (parsed.phase === "settled") {
            runProgressRevision = Math.max(
              runProgressRevision,
              parsed.revision
            );
            if (runProgress !== undefined) {
              runProgress = undefined;
              notify();
            }
          } else if (
            runStreamId !== undefined &&
            parsed.revision > runProgressRevision
          ) {
            runProgressRevision = parsed.revision;
            runProgress = parsed;
            notify();
          }
        }
      }
      const key = `${event.pluginId}\u0000${event.kind}`;
      const bucket = signalListeners.get(key);
      if (bucket) {
        for (const listener of bucket) {
          listener(event.payload);
        }
      }
      return;
    }

    if (event.streamId !== runStreamId || !assembler) {
      return;
    }

    await assembler.push(event.event);
    emit?.(event.event);

    if (event.event.type === "turn.steer") {
      removeInboxItem(event.event.inboxItemId);
      if (hasSubagentNotice(event.event.turn)) {
        void refreshSubagentStatuses();
      }
    }

    publish();
  };

  const readSessionEvents = async (
    stream: ReadableStream<SessionStreamEvent<AgentToolSet>>,
    controller: AbortController
  ): Promise<Error | undefined> => {
    const reader = stream.getReader();

    try {
      for (;;) {
        const { value, done } = await reader.read();

        if (done || connection !== controller) {
          return undefined;
        }

        await handleStreamEvent(value);
      }
    } catch (error) {
      return controller.signal.aborted ? undefined : toError(error);
    } finally {
      reader.releaseLock();
    }
  };

  const waitBeforeRetry = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        resolve();
      }, ms);
    });

  const connect = async (attempt = 0): Promise<void> => {
    if (connection || disposed) {
      return;
    }

    const controller = new AbortController();
    connection = controller;

    let failure: Error | undefined;

    try {
      const stream = await transport.openEvents({
        abortSignal: controller.signal,
        sessionId: id,
        ...(cursor === undefined ? {} : { since: formatSessionCursor(cursor) }),
      });

      if (stream && connection === controller) {
        failure = await readSessionEvents(stream, controller);
      }
    } catch (error) {
      failure = controller.signal.aborted ? undefined : toError(error);
    }

    if (connection !== controller) {
      return;
    }

    connection = null;

    if (disposed) {
      return;
    }

    const delay = RECONNECT_DELAYS_MS[attempt];
    if (delay !== undefined) {
      await waitBeforeRetry(delay);

      if (!disposed) {
        await connect(attempt + 1);
      }
      return;
    }

    settleRun(failure);
  };

  let currentProjection: ViewProjection | undefined = projection;
  const getProjection = () => currentProjection;

  const hydrateAndConnect = async (): Promise<void> => {
    hydrationSeq += 1;
    const token = hydrationSeq;
    activeHydration = token;

    try {
      const page = await transport.loadTranscript({
        sessionId: id,
        ...(currentProjection === undefined
          ? {}
          : { projection: currentProjection }),
      });

      if (disposed || activeHydration !== token) {
        return;
      }

      activeHydration = null;
      currentTurns = page.items.map(hydrateTranscriptTurn);
      registerHydratedItems(page.items, page.subagentStatuses);
      hasMoreTurns = page.hasMore;
      ({ nextBeforeTurnId, unloadedMetrics } = page);
      hydrated = true;
      notify();

      void connect();
      void refreshInbox();
    } catch (error) {
      if (disposed || activeHydration !== token) {
        return;
      }

      activeHydration = null;
      currentError = toError(error);
      status = "error";
      hydrated = true;
      notify();
    }
  };

  /**
   * Read the first page again, keeping the stream open.
   *
   * The connection is not reopened: the events of a run that is already
   * streaming stay on the same reader.
   */
  const reloadTranscript = async (): Promise<void> => {
    // A live run owns the loaded turns: its stream is the authority, and a page
    // read now would leave out the steps it has already streamed.
    if (disposed || assembler !== null) {
      return;
    }

    hydrationSeq += 1;
    const token = hydrationSeq;
    activeHydration = token;

    try {
      const page = await transport.loadTranscript({
        sessionId: id,
        ...(currentProjection === undefined
          ? {}
          : { projection: currentProjection }),
      });

      if (disposed || activeHydration !== token) {
        return;
      }

      activeHydration = null;
      currentTurns = page.items.map(hydrateTranscriptTurn);
      hydratedTrackers.clear();
      registerHydratedItems(page.items, page.subagentStatuses);
      hasMoreTurns = page.hasMore;
      ({ nextBeforeTurnId, unloadedMetrics } = page);
      notify();
    } catch (error) {
      if (!disposed && activeHydration === token) {
        activeHydration = null;
        currentError = toError(error);
        notify();
      }
    }
  };

  const setProjection = async (
    nextProjection?: ViewProjection
  ): Promise<void> => {
    currentProjection = nextProjection;
    notify();
    await reloadTranscript();
  };

  const loadOlderTurns = async (): Promise<void> => {
    if (disposed || loadingOlderTurns || !hasMoreTurns || !nextBeforeTurnId) {
      return;
    }

    loadingOlderTurns = true;
    notify();

    try {
      const page = await transport.loadTranscript({
        sessionId: id,
        beforeTurnId: nextBeforeTurnId,
        ...(currentProjection === undefined
          ? {}
          : { projection: currentProjection }),
      });

      if (disposed) {
        return;
      }

      const existingIds = new Set(currentTurns.map((turn) => turn.id));
      const olderTurns = page.items
        .map(hydrateTranscriptTurn)
        .filter((turn) => !existingIds.has(turn.id));

      registerHydratedItems(page.items, page.subagentStatuses);
      if (olderTurns.length > 0) {
        if (assembler !== null) {
          prependedTurns = [...olderTurns, ...prependedTurns];
          currentTurns = buildCombinedTurns(assembler.turns);
        } else {
          currentTurns = [...olderTurns, ...currentTurns];
        }
      }

      hasMoreTurns = page.hasMore;
      // The server states the totals of what is still older, so replacing the
      // prefix is enough: nothing is added twice and no turn is read again.
      ({ nextBeforeTurnId, unloadedMetrics } = page);
      loadingOlderTurns = false;
      notify();
    } catch (error) {
      if (disposed) {
        return;
      }

      loadingOlderTurns = false;
      notify();
      throw toError(error);
    }
  };

  const loadTurnSteps = async (turnId: string): Promise<void> => {
    if (disposed) {
      return;
    }

    const currentState = turnSteps[turnId];
    if (currentState?.loading) {
      return;
    }
    if (currentState?.loaded && !currentState.hasMore) {
      return;
    }

    const prevSteps = currentState?.steps ?? [];
    const beforeStepSeq = currentState?.loaded
      ? currentState.nextBeforeStepSeq
      : undefined;

    turnSteps = {
      ...turnSteps,
      [turnId]: {
        steps: prevSteps,
        loaded: currentState?.loaded ?? false,
        hasMore: currentState?.hasMore ?? true,
        nextBeforeStepSeq: currentState?.nextBeforeStepSeq,
        loading: true,
      },
    };
    notify();

    try {
      const page = await transport.loadTurnSteps({
        sessionId: id,
        turnId,
        ...(beforeStepSeq === undefined ? {} : { beforeStepSeq }),
      });

      if (disposed) {
        return;
      }

      const seenSeqs = new Set(prevSteps.map((entry) => entry.stepSeq));
      const freshSteps = page.steps.filter(
        (entry) => !seenSeqs.has(entry.stepSeq)
      );
      const mergedSteps = [...freshSteps, ...prevSteps].toSorted(
        (left, right) => left.stepSeq - right.stepSeq
      );

      turnSteps = {
        ...turnSteps,
        [turnId]: {
          steps: mergedSteps,
          loaded: true,
          hasMore: page.hasMore,
          nextBeforeStepSeq: page.nextBeforeStepSeq,
          loading: false,
        },
      };
      notify();
    } catch (error) {
      if (disposed) {
        return;
      }

      turnSteps = {
        ...turnSteps,
        [turnId]: {
          steps: prevSteps,
          loaded: currentState?.loaded ?? false,
          hasMore: currentState?.hasMore ?? true,
          nextBeforeStepSeq: currentState?.nextBeforeStepSeq,
          loading: false,
          error: toError(error),
        },
      };
      notify();
    }
  };

  const destroy = (): void => {
    disposed = true;
    activeHydration = null;
    connection?.abort();
    connection = null;
    // A read in flight belongs to the connection that is going away.
    activityRefreshSeq += 1;
    activityRefreshInFlight = undefined;
    queuedActivityEvents.length = 0;

    if (retryTimer !== undefined) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }
  };

  const start = (): void => {
    if (
      !disposed &&
      (activeHydration !== null ||
        connection !== null ||
        retryTimer !== undefined)
    ) {
      return;
    }

    disposed = false;

    if (!hydrated) {
      void hydrateAndConnect();
      return;
    }

    void connect();
    void refreshInbox();
  };

  const sendTurns = async ({
    turns: nextTurns,
    abortSignal,
    payload,
    approvals,
    expectRun,
    onRejected,
  }: SendTurnsOptions): Promise<void> => {
    const { write } = transport;
    if (!write) {
      throw new Error("This session is read-only.");
    }

    const idle = runStreamId === undefined;
    if (idle) {
      currentError = undefined;
      runEnded = false;
      status = "submitted";
      notify();
    }

    try {
      await write.send({
        sessionId: id,
        turns: nextTurns,
        abortSignal,
        payload,
        ...(approvals === undefined ? {} : { approvals }),
      });
    } catch (error) {
      onRejected?.(error);
      if (idle) {
        currentError = abortSignal.aborted ? undefined : toError(error);
        status = abortSignal.aborted ? "ready" : "error";
        notify();
      }
      throw error;
    }

    // The first accepted send is what gives a draft session a row to read
    // background activity from.
    if (!sessionEstablished) {
      sessionEstablished = true;
      void refreshActivities();
    }

    // Stay in `"submitted"` while expecting `run.start`; return to `"ready"` when
    // a held approval response answered only part of a multi-tool turn.
    if (idle && runStreamId === undefined && !expectRun) {
      status = "ready";
      notify();
    }
  };

  const sendDirect = async (
    turn: AgentUserTurn,
    payload: SubmitPayload
  ): Promise<void> => {
    const optimistic = !currentTurns.some((entry) => entry.id === turn.id);
    if (optimistic) {
      optimisticTurnIds.add(turn.id);
      currentTurns = [...currentTurns, turn];
      if (runStreamId !== undefined) {
        notify();
      }
    }

    try {
      await sendTurns({
        turns: currentTurns,
        abortSignal: new AbortController().signal,
        payload,
        expectRun: true,
        onRejected: () => {
          if (optimistic) {
            optimisticTurnIds.delete(turn.id);
            currentTurns = currentTurns.filter((entry) => entry.id !== turn.id);
            if (runStreamId !== undefined) {
              notify();
            }
          }
        },
      });
    } catch (error) {
      throw toError(error);
    }
  };

  const submit = async ({
    turn,
    mode,
    payload,
  }: SubmitOptions): Promise<void> => {
    const { write } = transport;
    if (!write) {
      throw new Error("This session is read-only.");
    }

    pendingTurns.set(turn.id, turn);

    if (currentTurns.length === 0) {
      try {
        await sendDirect(turn, payload);
      } catch (error) {
        pendingTurns.delete(turn.id);
        throw error;
      }
      return;
    }

    const enqueueTask = enqueueChain.then(async () => {
      const busy = isBusy();
      const effectiveMode: SubmitMode = busy
        ? (mode ?? "followup")
        : "followup";

      let item: InboxItem;
      try {
        const result = await write.inbox.enqueue({
          sessionId: id,
          dedupeKey: nanoid(),
          mode: effectiveMode,
          turn,
          model: payload.model,
          ...(payload.modelEffort === undefined
            ? {}
            : { modelEffort: payload.modelEffort }),
          ...(typeof payload.projectId === "string"
            ? { projectId: payload.projectId }
            : {}),
        });
        ({ item } = result);
      } catch (error) {
        pendingTurns.delete(turn.id);
        if (isSessionNotFound(error)) {
          await sendDirect(turn, payload);
          return;
        }
        throw error;
      }

      addInboxItem(item);
    });

    enqueueChain = enqueueTask.catch(() => {
      // Keep later enqueues running in order even if an earlier one fails.
    });

    await enqueueTask;
  };

  const sendPending = async (): Promise<void> => {
    const { write } = transport;
    if (!write) {
      return;
    }

    await write.resume({ sessionId: id });
    await refreshInbox();
  };

  const continueInterrupted = async (options?: {
    model?: ModelRef;
    modelEffort?: string;
  }): Promise<void> => {
    const { write } = transport;
    if (!write) {
      return;
    }

    status = "submitted";
    currentError = undefined;
    runEnded = false;
    notify();
    try {
      await write.continueInterrupted({
        sessionId: id,
        ...(options?.model === undefined ? {} : { model: options.model }),
        ...(options?.modelEffort === undefined
          ? {}
          : { modelEffort: options.modelEffort }),
      });
      await refreshInbox();
    } catch (error) {
      settleRun(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  };

  const forgetPending = (itemId: string): void => {
    const item = inbox.find((entry) => entry.id === itemId);
    if (item) {
      pendingTurns.delete(item.content.id);
    }
  };

  const cancelPending = async (itemId: string): Promise<void> => {
    const { write } = transport;
    if (!write) {
      return;
    }

    await write.inbox.cancel({ sessionId: id, itemId });
    forgetPending(itemId);
    removeInboxItem(itemId);
  };

  const clearPending = async (): Promise<void> => {
    const { write } = transport;
    if (!write) {
      return;
    }

    await write.inbox.clear({ sessionId: id });
    for (const item of inbox) {
      pendingTurns.delete(item.content.id);
    }
    bumpInbox();
    inbox = [];
    notify();
  };

  /** Fold one answer event into the loaded turns and the surfaces that show them. */
  const applyAnswerLocally = async (
    answer: TextStreamToolApprovalResponseEvent
  ): Promise<void> => {
    const target = findToolApprovalTarget(currentTurns, answer.approvalId);
    if (!target) {
      return;
    }

    const answerAssembler = new AgentTurnAssembler<AgentToolSet>({
      turns: currentTurns,
    });
    await answerAssembler.push(answer);

    currentTurns = [...answerAssembler.turns];
    const updatedTurn = currentTurns.find(
      (entry) => entry.id === target.turnId
    );
    if (updatedTurn?.type === "assistant") {
      syncLoadedTurnSteps(target.turnId, updatedTurn.content);
    }
    syncLiveSummariesAndSubagents(currentTurns);
    notify();
  };

  const applyToolApprovalAnswer = ({
    approvalId,
    approved,
    reason,
    allowRuleScope,
  }: ApplyToolApprovalAnswerInput): void => {
    const target = findToolApprovalTarget(currentTurns, approvalId);
    if (!target) {
      return;
    }

    void applyAnswerLocally({
      approvalId,
      approved,
      createdAt: Date.now(),
      id: target.toolCallId,
      stepId: target.stepId,
      turnId: target.turnId,
      type: "tool.approval-response",
      ...(reason === undefined ? {} : { reason }),
      ...(allowRuleScope === undefined ? {} : { allowRuleScope }),
    });
  };

  const addToolApprovalResponse = async ({
    approvalId,
    approved,
    reason,
    allowRuleScope,
    data,
    payload,
    abortSignal,
  }: AddToolApprovalResponseOptions): Promise<void> => {
    if (!transport.write) {
      throw new Error("This session is read-only.");
    }

    const target = findToolApprovalTarget(currentTurns, approvalId);

    if (!target) {
      return;
    }

    const answeredAt = Date.now();

    const answer = {
      type: "tool.approval-response",
      id: target.toolCallId,
      approvalId,
      approved,
      ...(reason ? { reason } : {}),
      ...(allowRuleScope ? { allowRuleScope } : {}),
      ...(data ? { data } : {}),
      turnId: target.turnId,
      stepId: target.stepId,
      createdAt: answeredAt,
    } satisfies TextStreamToolApprovalResponseEvent;

    await applyAnswerLocally(answer);

    await sendTurns({
      turns: currentTurns,
      abortSignal: abortSignal ?? new AbortController().signal,
      payload,
      approvals: [answer],
      expectRun: findToolApprovalRequests(currentTurns).length === 0,
    });
  };

  const stop = async (options: StopOptions = {}): Promise<void> => {
    const { write } = transport;
    if (!write) {
      return;
    }

    settleRun(undefined);

    try {
      await write.stop({
        sessionId: id,
        ...(options.keepSubagents === true ? { keepSubagents: true } : {}),
      });
    } catch {
      // Stopping an idle session is a no-op; transient transport errors are already settled locally.
    }
  };

  return {
    subscribe,
    getTurns,
    getTurnSummaries,
    getUnloadedMetrics,
    getSubagentStatuses,
    getTurnSteps,
    hasMoreTurns: getHasMoreTurns,
    isLoadingOlderTurns: getIsLoadingOlderTurns,
    getStatus,
    getError,
    getInbox,
    getActivities,
    getRunProgress,
    hasLoadedActivities,
    refreshActivities,
    stopSubagent,
    respondSubagentApproval,
    reloadTranscript,
    getProjection,
    setProjection,
    applyToolApprovalAnswer,
    killJob,
    cancelTimer,
    openJobOutput,
    isHydrated,
    hasRunEnded,
    loadOlderTurns,
    loadTurnSteps,
    submit,
    sendPending,
    continueInterrupted,
    cancelPending,
    clearPending,
    addToolApprovalResponse,
    stop,
    onExtensionSignal,
    destroy,
    start,
  };
}
