import type {
  AgentStep,
  AgentToolSet,
  SessionEventInput,
  SessionEventRecord,
} from "@workspace/agent-client";

/** The default number of events one page of the timeline holds. */
export const DEFAULT_SESSION_EVENT_PAGE_SIZE = 200;
/** The smallest hot log that cold compression may seal. */
export const COLD_COMPRESS_MIN_BYTES = 64 * 1024;
/** The default number of idle days before a hot log becomes cold. */
export const DEFAULT_COMPRESS_IDLE_DAYS = 7;
/** The zstd level a cold log uses: fast, and well inside the usual ratio. */
export const COLD_COMPRESS_LEVEL = 3;
/** The number of idle sessions whose in-memory index the hot path keeps. */
export const HOT_INDEX_LIMIT = 16;
/** The number of cold sessions whose decompressed text the cold path keeps. */
export const COLD_CACHE_LIMIT = 4;

/** The latest snapshot of one step, with the position and the order it holds. */
export type LatestStepSnapshot = {
  seq: number;
  stepSeq: number;
  step: AgentStep<AgentToolSet>;
};

/** One run lifecycle fact, as a reader of the record sees it. */
export type RunFact = {
  type: "run.start" | "run.end";
  runId: string | null;
  at: number;
};

/** What a position page of one turn's step chain reports. */
export type StepPositionPage = {
  /** The positions on the page, in the order the caller asked for. */
  stepSeqs: number[];
  /** Whether the chain holds a further position past this page. */
  hasMore: boolean;
};

/**
 * The storage port of the Session Event Log.
 *
 * The log is the only truth of a session: a turn row is a read model over it,
 * and a step exists only inside it. This port holds the whole append path and
 * every read the store units need, so a second backend can replace the first
 * without a change above it.
 *
 * Two rules belong to the port, not to an adapter:
 *
 * - `seq` grows by one per session and orders the record. `at` orders the
 *   timeline, and the two clocks are never mixed.
 * - A reader skips a type or a version it does not know. It never fails a read
 *   because a later build wrote a fact.
 */
export interface SessionEventLog {
  /**
   * Append one fact and return its `seq`.
   *
   * The append runs alone for the session that it changes, so two writers can
   * never take one number.
   */
  append(input: {
    sessionId: string;
    event: SessionEventInput;
  }): Promise<number>;

  /** Every fact of one session, oldest first. */
  readSession(sessionId: string): Promise<SessionEventRecord[]>;

  /** The timeline: the facts after `afterSeq`, up to `limit` of them. */
  readTimeline(input: {
    sessionId: string;
    afterSeq?: number;
    limit: number;
  }): Promise<SessionEventRecord[]>;

  /** The `step.settle` facts of the named turns. */
  readStepEvents(input: {
    sessionId: string;
    turnIds: readonly string[];
  }): Promise<SessionEventRecord[]>;

  /** The `step.settle` facts at the named positions of one turn. */
  readStepSnapshots(input: {
    sessionId: string;
    turnId: string;
    stepSeqs: readonly number[];
  }): Promise<SessionEventRecord[]>;

  /** The positions of one turn's steps, paged from either end. */
  readStepPositions(input: {
    sessionId: string;
    turnId: string;
    beforeStepSeq?: number;
    afterStepSeq?: number;
    limit: number;
  }): Promise<StepPositionPage>;

  /** The latest snapshot of one step, and the position it holds. */
  readLatestStepSnapshot(input: {
    sessionId: string;
    turnId: string;
    stepId: string;
  }): Promise<LatestStepSnapshot | null>;

  /** How many `step.settle` facts one step holds. */
  countStepSettles(input: {
    sessionId: string;
    stepId: string;
  }): Promise<number>;

  /** The position that a newly settled step takes in one turn. */
  nextStepSeq(input: { sessionId: string; turnId: string }): Promise<number>;

  /** The run that wrote the latest snapshot of a step. */
  readStepRunId(input: {
    sessionId: string;
    stepId: string;
  }): Promise<string | null>;

  /** The payload of a turn's latest `turn.settle`, or undefined. */
  readLatestTurnSettle(input: {
    sessionId: string;
    turnId: string;
  }): Promise<unknown>;

  /** The run lifecycle facts of one session, oldest first. */
  readRunFacts(sessionId: string): Promise<RunFact[]>;

  /** Whether one run already recorded its end. */
  hasRunEnd(input: { sessionId: string; runId: string }): Promise<boolean>;

  /** The payload of the newest compaction step among the named turns. */
  readLatestCompaction(input: {
    sessionId: string;
    turnIds: readonly string[];
  }): Promise<unknown>;
}

/**
 * A backend that keeps a cold form of one session's log.
 *
 * Cold storage belongs to the file backend, not to the port: the table has one
 * copy of every fact and nothing to compress. The store asks this question once,
 * before its idle pass, instead of calling a method that always says no.
 */
export interface ColdEventLog extends SessionEventLog {
  /**
   * Compress one idle session's hot log in place; true when it became cold.
   */
  seal(input: {
    sessionId: string;
    idleDays: number;
    now: number;
  }): Promise<boolean>;
}

/**
 * Whether one backend keeps a cold form of a session log.
 * @param log - the backend to ask.
 * @returns true when the backend can seal and unseal a log.
 */
export function isColdEventLog(log: SessionEventLog): log is ColdEventLog {
  return "seal" in log;
}

/** The name of the backend that `AIFY_EVENT_STORE` selects. */
export type SessionEventLogBackend = "jsonl" | "sqlite";
