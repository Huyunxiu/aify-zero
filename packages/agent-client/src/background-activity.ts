import type { SessionStatus } from "./transcript";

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

/** Persisted recurrence rule for one schedule `Timer`. */
export type RecurrenceRule =
  | { type: "daily"; at: string; timeZone: string }
  | { type: "weekly"; at: string; weekdays: number[]; timeZone: string }
  | { type: "interval"; everySeconds: number };

/** The custom Bot a Subagent ran as; absent for a built-in Subagent type. */
export type SubagentDelegateBot = {
  id: string;
  name: string;
  avatarPath: string | null;
};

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

/** Summary of one pending `Timer` owned by a session. */
export type BackgroundTimerItem = {
  id: string;
  kind: "follow-up" | "schedule";
  note: string;
  dueAt: number;
  recurrence: RecurrenceRule | null;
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
