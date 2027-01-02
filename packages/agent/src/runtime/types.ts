import type {
  AgentUserTurn,
  ApprovalPolicy,
  MemoryScopeRef,
  TextStreamToolApprovalResponseEvent,
  NoticeForm,
} from "@workspace/agent-client";
import type { ModelEffort } from "@workspace/shared/constants";
import type { ModelRef } from "@workspace/shared/model";

import type { SessionAssemblyPurpose } from "../agent-factory";
import type { InboxMode } from "../inbox/delivery";
import type { AgentStore, SessionEndStatus } from "../storage";
import type { RecoveryOutcome, RecoveryStore } from "../storage/recovery";

/** Store surface required by the runner: session, turns, steps, inbox, and recovery. */
export type AgentRunnerStore = AgentStore & RecoveryStore;

/** Outcome of preparing a run after delivering or resuming items. */
export type RunStart =
  | {
      /** Unanswered tool approvals remain; no stream opened. */
      status: "held";
      awaitingToolApprovals: number;
    }
  | {
      status: "running";
      activeStreamId: string;
      /** Resolves with the end status of the run; the runner decides whether to advance. */
      settled: Promise<SessionEndStatus>;
    };

/** Result of `start()`; recovery failures do not reject and land here instead. */
export type RunnerStartReport = {
  recovered: RecoveryOutcome[];
  woken: string[];
  failures: { sessionId?: string; error: string }[];
};

/** Terminal reasons that pause the runner's queue. */
export type PauseReason = "error" | "canceled" | "interrupted";

/** A started run; narrows `RunStart` to the `running` branch. */
export type StartedRun = Extract<RunStart, { status: "running" }>;

export type RunnerState = {
  running: string[];
  waiting: string[];
  paused: { sessionId: string; reason: PauseReason }[];
};

/**
 * What a stop does to the subagents of the session it stops.
 *
 * `stop` (the default) takes them along, since a stop that left children
 * writing files and spending tokens would not stop anything. `keep` ends the
 * run only; children report when they finish, and those reports wait for the
 * next turn instead of starting one.
 */
export type StopOptions = {
  readonly subagents?: "stop" | "keep";
};

export type CreateSessionInput = {
  sessionId: string;
  title?: string;
  botId?: string;
  projectId?: string;
  computerId?: string;
  metadata?: unknown;
  /**
   * The initial Approval Policy of the session. It applies only when the row is new.
   *
   * The layer ignores it when the row exists: the user probably changed it mid-session, and a resend must not overwrite it.
   */
  approvalPolicy?: ApprovalPolicy;
};

export type EnqueueInput = {
  sessionId: string;
  turn: AgentUserTurn;
  model: ModelRef;
  effort?: ModelEffort;
  projectId?: string;
  /** Defaults to `followup`: queues for the next run rather than steering into the active turn. */
  mode?: InboxMode;
  /** Defaults to `turn.id` so retries of the same message do not duplicate. */
  dedupeKey?: string;
};

export type EnqueueNoticeInput = {
  sessionId: string;
  /** Notice body formatted by the producer, structured like a user turn. */
  text: string;
  /** Idempotency key; repeated settlement of the same unit does not queue a second notice. */
  dedupeKey: string;
  /**
   * Which notice this is: the inbox kind it is filed under and the step source
   * its turn carries.
   *
   * The producer names it. The runner does not assume a job: two producers
   * already share this path, and a third would not be a job either.
   */
  form: NoticeForm;
};

export type ResumeInput = {
  sessionId: string;
  approvals: TextStreamToolApprovalResponseEvent[];
  model: ModelRef;
  effort?: ModelEffort;
};

/** Input for continuing a session after a Run Guard interruption. */
export type ContinueInterruptedInput = {
  sessionId: string;
  model?: ModelRef;
  effort?: ModelEffort;
};

/** Lookup keys handed to the host resolver to fetch host-owned facts for a run. */
export type ResolveHostInput = {
  sessionId: string;
  model: ModelRef;
  effort?: ModelEffort;
  botId?: string;
  projectId?: string;
  computerId?: string;
  /** Explicit Memory scopes for a Dreaming batch; absent on ordinary Runs. */
  memoryScopes?: readonly MemoryScopeRef[];
  /**
   * What the assembly is for.
   *
   * A `compaction` assembly needs the summary inputs only, so the host leaves
   * out the MCP, skill, and context extensions. Omitted means a full turn.
   */
  purpose?: SessionAssemblyPurpose;
};

/** Runner logger surface; tests can pass a collector. */
export type AgentRunnerLogger = {
  warn(message: string, error?: unknown): void;
};

/** One Dreaming pass, as the runner runs it. */
export type RunDreamingInput = {
  /** The Bot whose run configuration hosts the Dreaming pass. */
  botId: string;
  /** Optional attached Project scope for the Dreaming pass. */
  projectId?: string;
  model: ModelRef;
  effort?: ModelEffort;
  /** The task prompt naming sessions, scopes, and Dreaming rules. */
  prompt: string;
  /** The exact Memory scopes the pass may read and change. */
  memoryScopes?: readonly MemoryScopeRef[];
  /** Stops the pass; the caller records it as canceled. */
  signal?: AbortSignal;
};

/** What one Dreaming pass did. */
export type MemoryDreamOutcome = {
  /** The hidden session that held the pass; it is removed before this returns. */
  sessionId: string;
  status: "done" | "failed" | "canceled";
  /** The assistant's closing summary text, when the pass produced one. */
  text: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  } | null;
  error?: string;
};
