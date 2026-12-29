import type {
  AgentStreamEvent,
  AgentToolSet,
  AgentTurn,
  BranchMetrics,
  InboxItem,
  JobOutputStreamEvent,
  SessionBackgroundActivities,
  SessionStatus,
  SubagentApprovalOutcome,
  TurnSummary,
} from "@workspace/agent-client";
import type { ModelRef } from "@workspace/shared/model";
import * as React from "react";

import { createSessionClient } from "../lib/session/session-client";
import type {
  AddToolApprovalResponseOptions,
  ApplyToolApprovalAnswerInput,
  SessionClient,
  SessionClientStatus,
  SessionTransport,
  StopOptions,
  SubagentApprovalRequest,
  SubmitMode,
  SubmitOptions,
  SubmitPayload,
  TurnStepsState,
} from "../lib/session/session-client";

export type {
  AddToolApprovalResponseOptions,
  ApplyToolApprovalAnswerInput,
  SessionClientStatus,
  SessionTransport,
  StopOptions,
  SubagentApprovalRequest,
  SubmitMode,
  SubmitOptions,
  SubmitPayload,
  TurnStepsState,
};

export type UseAgentSessionOptions = {
  id: string;
  transport: SessionTransport;
  /** Whether to hydrate turns on mount (`true` by default; `false` for drafts). */
  hydrate?: boolean;
  /**
   * Whether to start the stream (`true` by default).
   *
   * A disabled client keeps its initial state and opens no read or connection.
   */
  enabled?: boolean;
  throttleMs?: number;
  /** Called for every stream event as it arrives, before folding into turns. */
  onEvent?: (event: AgentStreamEvent<AgentToolSet>) => void;
};

export type UseAgentSessionResponse = {
  turns: AgentTurn<AgentToolSet>[];
  turnSummaries: Readonly<Record<string, TurnSummary>>;
  unloadedMetrics: BranchMetrics | undefined;
  subagentStatuses: Readonly<Record<string, SessionStatus>>;
  turnSteps: Readonly<Record<string, TurnStepsState>>;
  hasMoreTurns: boolean;
  loadingOlderTurns: boolean;
  pendingMessages: InboxItem[];
  /** The background activities of the session, or `undefined` before the first read. */
  activities: SessionBackgroundActivities | undefined;
  /** Whether the aggregate read finished; an empty snapshot then means "nothing runs". */
  hasLoadedActivities: boolean;
  hydrated: boolean;
  /** Whether the current status came from an ended Run stream. */
  runEnded: boolean;
  loadOlderTurns: () => Promise<void>;
  loadTurnSteps: (turnId: string) => Promise<void>;
  refreshActivities: () => Promise<void>;
  stopSubagent: (subagentSessionId: string) => Promise<{ stopped: boolean }>;
  /** Answers one held Tool call of a Subagent and reads the activities again. */
  respondSubagentApproval: (
    input: SubagentApprovalRequest
  ) => Promise<SubagentApprovalOutcome>;
  /** Reads the first page of the record again, keeping the stream open. */
  reloadTranscript: () => Promise<void>;
  /** Writes an answer this view sent from another surface into the turns. */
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
  onExtensionSignal: SessionClient["onExtensionSignal"];
  error: Error | undefined;
  status: SessionClientStatus;
};

/**
 * Owns one session client for the lifetime of the calling component.
 *
 * The caller gets a stable store but no subscriptions. Use this when one
 * surface owns the stream and the surfaces beside it bind only the slices they
 * read.
 */
export function useSessionClient({
  enabled = true,
  hydrate = true,
  id,
  onEvent,
  throttleMs,
  transport,
}: UseAgentSessionOptions): SessionClient {
  const clientRef = React.useRef<SessionClient | null>(null);
  const clientIdRef = React.useRef(id);
  const onEventRef = React.useRef(onEvent);
  onEventRef.current = onEvent;

  const emit = React.useCallback((event: AgentStreamEvent<AgentToolSet>) => {
    onEventRef.current?.(event);
  }, []);

  if (clientRef.current === null || clientIdRef.current !== id) {
    clientIdRef.current = id;
    clientRef.current = createSessionClient({
      id,
      transport,
      hydrate,
      throttleMs,
      emit,
    });
  }

  const sessionClient = clientRef.current;

  // Bind connection lifetime to the mounted component; StrictMode unmounts and
  // remounts once in development, so `start` must re-open cleanly after `destroy`.
  // A disabled client stays idle.
  React.useEffect(() => {
    if (!enabled) {
      return;
    }

    sessionClient.start();

    return () => sessionClient.destroy();
  }, [enabled, sessionClient]);

  return sessionClient;
}

/** The slices of a conversation body; the page owns the activity value. */
export type ConversationSession = Omit<
  UseAgentSessionResponse,
  "activities" | "hasLoadedActivities"
>;

/**
 * Binds the record slices of one session client to React.
 *
 * This binds every slice that the conversation body reads, but not the
 * background activity. The page that owns the activity value subscribes to
 * those slices at the same client, so a body that does not draw the activity
 * does not re-render when it changes.
 */
export function useConversationSession(
  sessionClient: SessionClient
): ConversationSession {
  const turns = React.useSyncExternalStore(
    sessionClient.subscribe,
    sessionClient.getTurns,
    sessionClient.getTurns
  );
  const turnSummaries = React.useSyncExternalStore(
    sessionClient.subscribe,
    sessionClient.getTurnSummaries,
    sessionClient.getTurnSummaries
  );
  const unloadedMetrics = React.useSyncExternalStore(
    sessionClient.subscribe,
    sessionClient.getUnloadedMetrics,
    sessionClient.getUnloadedMetrics
  );
  const subagentStatuses = React.useSyncExternalStore(
    sessionClient.subscribe,
    sessionClient.getSubagentStatuses,
    sessionClient.getSubagentStatuses
  );
  const turnSteps = React.useSyncExternalStore(
    sessionClient.subscribe,
    sessionClient.getTurnSteps,
    sessionClient.getTurnSteps
  );
  const hasMoreTurns = React.useSyncExternalStore(
    sessionClient.subscribe,
    sessionClient.hasMoreTurns,
    sessionClient.hasMoreTurns
  );
  const loadingOlderTurns = React.useSyncExternalStore(
    sessionClient.subscribe,
    sessionClient.isLoadingOlderTurns,
    sessionClient.isLoadingOlderTurns
  );
  const status = React.useSyncExternalStore(
    sessionClient.subscribe,
    sessionClient.getStatus,
    sessionClient.getStatus
  );
  const error = React.useSyncExternalStore(
    sessionClient.subscribe,
    sessionClient.getError,
    sessionClient.getError
  );
  const pendingMessages = React.useSyncExternalStore(
    sessionClient.subscribe,
    sessionClient.getInbox,
    sessionClient.getInbox
  );
  const hydrated = React.useSyncExternalStore(
    sessionClient.subscribe,
    sessionClient.isHydrated,
    sessionClient.isHydrated
  );
  const runEnded = React.useSyncExternalStore(
    sessionClient.subscribe,
    sessionClient.hasRunEnded,
    sessionClient.hasRunEnded
  );

  return {
    turns,
    turnSummaries,
    unloadedMetrics,
    subagentStatuses,
    turnSteps,
    hasMoreTurns,
    loadingOlderTurns,
    pendingMessages,
    hydrated,
    runEnded,
    loadOlderTurns: sessionClient.loadOlderTurns,
    loadTurnSteps: sessionClient.loadTurnSteps,
    refreshActivities: sessionClient.refreshActivities,
    stopSubagent: sessionClient.stopSubagent,
    respondSubagentApproval: sessionClient.respondSubagentApproval,
    reloadTranscript: sessionClient.reloadTranscript,
    applyToolApprovalAnswer: sessionClient.applyToolApprovalAnswer,
    killJob: sessionClient.killJob,
    cancelTimer: sessionClient.cancelTimer,
    openJobOutput: sessionClient.openJobOutput,
    submit: sessionClient.submit,
    sendPending: sessionClient.sendPending,
    continueInterrupted: sessionClient.continueInterrupted,
    cancelPending: sessionClient.cancelPending,
    clearPending: sessionClient.clearPending,
    addToolApprovalResponse: sessionClient.addToolApprovalResponse,
    stop: sessionClient.stop,
    onExtensionSignal: sessionClient.onExtensionSignal,
    error,
    status,
  };
}

/**
 * Binds every slice of one session client to React, activity included.
 */
export function useAgentSessionSnapshot(
  sessionClient: SessionClient
): UseAgentSessionResponse {
  const conversation = useConversationSession(sessionClient);
  const activities = React.useSyncExternalStore(
    sessionClient.subscribe,
    sessionClient.getActivities,
    sessionClient.getActivities
  );
  const hasLoadedActivities = React.useSyncExternalStore(
    sessionClient.subscribe,
    sessionClient.hasLoadedActivities,
    sessionClient.hasLoadedActivities
  );

  return { ...conversation, activities, hasLoadedActivities };
}

/**
 * Thin React binding over {@link createSessionClient}.
 */
export function useAgentSession(
  options: UseAgentSessionOptions
): UseAgentSessionResponse {
  return useAgentSessionSnapshot(useSessionClient(options));
}
