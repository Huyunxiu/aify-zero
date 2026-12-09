import type { AllowRuleScope, ApprovalRequestDescriptor } from "./allow-rule";
import type { SessionStatus } from "./transcript";
import type { JSONObject } from "./types";

/** Lifecycle states of one background `Job`. */
export type JobStatus =
  | "running"
  | "stopping"
  | "completed"
  | "killed"
  | "failed";

/** Output stream channel tag for a `Job` chunk. */
export type JobChannel = "stdout" | "stderr" | "log";

/** One chunk inside a `Job` output ring buffer. */
export type JobChunk = {
  /** Byte offset where this chunk starts; stays fixed once assigned. */
  readonly at: number;
  /** Raw text of this chunk. */
  readonly text: string;
  /** Stream tag; omitted when the producer did not label channels. */
  readonly channel?: JobChannel;
  /** Marks lost bytes before this chunk from ring eviction or producer drops. */
  readonly gapBefore?: true;
};

/** The custom Bot a Subagent ran as; absent for a built-in Subagent type. */
export type SubagentDelegateBot = {
  id: string;
  name: string;
  avatarPath: string | null;
};

/**
 * One Tool call of a `Subagent` that waits for a person's decision.
 *
 * A parked child holds one of these for each call whose approval is still open.
 * The ids name the Turn and the Step that hold the question, so an answer
 * written from any surface lands on the row that asked.
 */
export type SubagentPendingApproval = {
  /** The question's own id, which an answer names. */
  approvalId: string;
  /** The Turn that holds the question. */
  turnId: string;
  /** The Step that holds the question. */
  stepId: string;
  toolCallId: string;
  /**
   * The Tool a person is asked about.
   *
   * A routed call names the Tool it reaches, not the routing Tool, so the reader
   * knows which MCP Tool will run.
   */
  toolName: string;
  /**
   * The input of that Tool, in the same unwrapped form, as text a reader checks.
   *
   * It travels in every activity event, so it carries only what a decision
   * needs. An input longer than the limit arrives cut, and `inputTruncated`
   * says so.
   */
  inputText: string;
  /** Set when {@link inputText} holds the front of a longer input. */
  inputTruncated?: boolean;
  /** Rationale or escalation note attached to this approval request. */
  requestReason?: string;
  /** Structured descriptor (rule suggestion, judge escalation metadata). */
  descriptor?: ApprovalRequestDescriptor;
  /** When the Tool asked for the decision. */
  createdAt: number;
};

/** One person's answer to one held Tool call of a `Subagent`. */
export type SubagentApprovalAnswer = {
  /** The question's own id, as the pending list gave it. */
  approvalId: string;
  approved: boolean;
  /** The note a refusal carries; it reaches the child model. */
  reason?: string;
  /** Opaque payload kept on the approval; the model never reads it. */
  data?: JSONObject;
  /** Optional scope to persist a server-suggested Allow Rule when approving. */
  allowRuleScope?: AllowRuleScope;
};

/**
 * What one approval request did.
 *
 * `held` means a call of the same Step still waits for an answer, so the child
 * stays parked. `resumed` means every call is answered and a run has started.
 */
export type SubagentApprovalOutcome =
  | { status: "held"; awaitingToolApprovals: number }
  | { status: "resumed" };

/** Summary of one `Subagent` owned by a session. */
export type BackgroundSubagentItem = {
  sessionId: string;
  name: string;
  subagentType: string;
  /** The one line the parent asked for, for a reader who forgot the brief. */
  description: string;
  status: SessionStatus;
  createdAt: number;
  updatedAt: number;
  /** Timestamp when the active child run started, when running. */
  runningSince?: number;
  /** The custom Bot that ran this Subagent, so the row can show who did the work. */
  delegateBot?: SubagentDelegateBot;
  /**
   * The calls that hold this Subagent in `wait_review`.
   *
   * Absent or empty when no decision is open, so a reader never draws an empty
   * approval bar.
   */
  pendingApprovals?: SubagentPendingApproval[];
};

/** Summary of one `Job` owned by a session. */
export type BackgroundJobItem = {
  id: string;
  kind: string;
  label: string;
  /** The command the job runs; a kind that runs no command omits it. */
  command?: string;
  status: JobStatus;
  progress?: string;
  detail?: string;
  startedAt: number;
  finishedAt?: number;
  outputBytes: number;
  spillPaths: string[];
};

/** Summary of one pending `Timer` owned by a session; a Timer is one one-shot follow-up. */
export type BackgroundTimerItem = {
  id: string;
  note: string;
  dueAt: number;
  createdAt: number;
};

/** Aggregate snapshot of all background activities owned by one session. */
export type SessionBackgroundActivities = {
  subagents: BackgroundSubagentItem[];
  jobs: BackgroundJobItem[];
  timers: BackgroundTimerItem[];
};

/** Transient update event delivered over `Session Event Stream`. */
export type BackgroundActivityEvent =
  | { kind: "subagent"; action: "upsert"; item: BackgroundSubagentItem }
  | { kind: "job"; action: "upsert"; item: BackgroundJobItem }
  | { kind: "job"; action: "removed"; id: string }
  | { kind: "timer"; action: "upsert"; item: BackgroundTimerItem }
  | { kind: "timer"; action: "removed"; id: string };

/** SSE frame returned while watching a single `Job` output stream. */
export type JobOutputStreamEvent =
  | {
      type: "chunks";
      chunks: JobChunk[];
      nextOffset: number;
      lossy: boolean;
      spillPaths: string[];
    }
  | {
      type: "status";
      job: BackgroundJobItem;
    }
  | {
      type: "done";
      job: BackgroundJobItem;
      result?: string;
      spillPaths: string[];
    };
