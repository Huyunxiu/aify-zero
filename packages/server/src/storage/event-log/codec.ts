import { SESSION_EVENT_VERSION } from "@workspace/agent-client";
import type {
  SessionEventInput,
  SessionEventRecord,
} from "@workspace/agent-client";

/** The name of the hot file inside one session directory. */
export const EVENT_LOG_FILE = "events.jsonl";
/** The name of the cold file inside one session directory. */
export const EVENT_LOG_COLD_FILE = "events.jsonl.zst";
/** The suffix of a file that an atomic replace is still writing. */
export const EVENT_LOG_TEMP_SUFFIX = ".tmp";

/**
 * One line of a session's event file, without its payload.
 *
 * The index keeps these and not the bodies: a step body is read by its byte
 * range only when a caller asks for that step.
 */
export type EventLineMeta = {
  seq: number;
  type: string;
  v: number;
  at: number;
  turnId?: string;
  stepId?: string;
  runId?: string;
  stepSeq?: number;
  /** Where the line starts in the file, in bytes. */
  offset: number;
  /** How many bytes the line holds, including its newline. */
  length: number;
  /** Whether the line settles a compaction step. */
  isCompaction: boolean;
  /** Whether this build cannot read the line, so every read skips it. */
  unsupported: boolean;
};

/** A session event file that this build cannot read. */
export class CorruptEventLogError extends Error {
  readonly sessionId: string;

  constructor(sessionId: string, reason: string) {
    super(`corrupt session event log for ${sessionId}: ${reason}`);
    this.name = "CorruptEventLogError";
    this.sessionId = sessionId;
  }
}

/** The line one fact becomes. A null key is absent, so the line stays small. */
export function encodeEventLine(seq: number, input: SessionEventInput): string {
  const record: Record<string, unknown> = {
    seq,
    type: input.type,
    v: input.v ?? SESSION_EVENT_VERSION,
    at: input.at,
  };
  if (input.turnId !== null && input.turnId !== undefined) {
    record.turnId = input.turnId;
  }
  if (input.stepId !== null && input.stepId !== undefined) {
    record.stepId = input.stepId;
  }
  if (input.runId !== null && input.runId !== undefined) {
    record.runId = input.runId;
  }
  if (input.stepSeq !== null && input.stepSeq !== undefined) {
    record.stepSeq = input.stepSeq;
  }
  record.payload = input.payload;

  return `${JSON.stringify(record)}\n`;
}

/** One parsed line, with the owning session supplied by the reader. */
export type ParsedEventLine = {
  record: SessionEventRecord;
  meta: EventLineMeta;
};

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : undefined;
}

/** A value as a string, or undefined when it is absent or another type. */
function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Read one line of a session's event file.
 *
 * A line that is not a fact this build can read is corruption, not a fact to
 * skip: `seq` and `at` are the two clocks of the record, and a line without
 * them cannot sit in it. An unknown `type` or a later `v` is different — it is
 * a fact of a later build, and the read skips it.
 * @param sessionId - the session that owns the file.
 * @param line - one line, without its newline.
 * @param offset - where the line starts in the file, in bytes.
 * @param length - how many bytes the line holds, including its newline.
 * @returns the record and the metadata the index keeps.
 */
export function decodeEventLine(
  sessionId: string,
  line: string,
  offset: number,
  length: number
): ParsedEventLine {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new CorruptEventLogError(sessionId, `line at ${offset} is not JSON`);
  }

  const value = objectOf(parsed);
  if (value === undefined) {
    throw new CorruptEventLogError(
      sessionId,
      `line at ${offset} is not an object`
    );
  }

  const { seq, type, v, at } = value;
  if (
    typeof seq !== "number" ||
    !Number.isInteger(seq) ||
    typeof type !== "string" ||
    typeof v !== "number" ||
    !Number.isInteger(v) ||
    typeof at !== "number"
  ) {
    throw new CorruptEventLogError(
      sessionId,
      `line at ${offset} has no seq, type, v, and at`
    );
  }

  const turnId = optionalString(value.turnId);
  const stepId = optionalString(value.stepId);
  const runId = optionalString(value.runId);
  const stepSeq =
    typeof value.stepSeq === "number" && Number.isInteger(value.stepSeq)
      ? value.stepSeq
      : undefined;
  const { payload } = value;
  const unsupported = v > SESSION_EVENT_VERSION;
  const isCompaction =
    type === "step.settle" &&
    objectOf(objectOf(payload)?.step)?.type === "compaction";

  return {
    record: {
      id: seq,
      sessionId,
      seq,
      type,
      v,
      at,
      ...(turnId === undefined ? {} : { turnId }),
      ...(stepId === undefined ? {} : { stepId }),
      ...(runId === undefined ? {} : { runId }),
      ...(stepSeq === undefined ? {} : { stepSeq }),
      payload,
    },
    meta: {
      seq,
      type,
      v,
      at,
      ...(turnId === undefined ? {} : { turnId }),
      ...(stepId === undefined ? {} : { stepId }),
      ...(runId === undefined ? {} : { runId }),
      ...(stepSeq === undefined ? {} : { stepSeq }),
      offset,
      length,
      isCompaction,
      unsupported,
    },
  };
}

/** What a scan of one session's event file reports. */
export type ScannedEventFile = {
  metas: EventLineMeta[];
  /** The number of bytes at the end that hold no complete line. */
  tornBytes: number;
};

/**
 * Scan every line of one event file.
 *
 * A file can end in a torn line: a process that stopped between the bytes of a
 * line and its newline. That tail is reported, so the caller of a hot file
 * truncates it. A line in the middle that this build cannot read is corruption
 * and throws: dropping it would drop history.
 * @param sessionId - the session that owns the file.
 * @param bytes - the whole file.
 * @returns the per-line metadata and the size of a torn tail.
 */
export function scanEventBuffer(
  sessionId: string,
  bytes: Buffer
): ScannedEventFile {
  const metas: EventLineMeta[] = [];
  let offset = 0;
  let previousSeq = 0;

  while (offset < bytes.length) {
    const newline = bytes.indexOf(0x0a, offset);
    if (newline === -1) {
      // Every write ends with a newline, so these bytes are a write that
      // stopped halfway.
      return { metas, tornBytes: bytes.length - offset };
    }

    const line = bytes.toString("utf-8", offset, newline);
    const length = newline - offset + 1;
    const isFinalLine = newline === bytes.length - 1;

    let meta: EventLineMeta;
    try {
      ({ meta } = decodeEventLine(sessionId, line, offset, length));
    } catch (error) {
      // A complete-looking last line can be the half of a write that stopped
      // after its newline. A line before it that this build cannot read is
      // corruption: dropping it would drop history.
      if (isFinalLine && error instanceof CorruptEventLogError) {
        return { metas, tornBytes: bytes.length - offset };
      }
      throw error;
    }

    if (meta.seq <= previousSeq) {
      throw new CorruptEventLogError(
        sessionId,
        `seq ${meta.seq} does not follow ${previousSeq}`
      );
    }
    previousSeq = meta.seq;
    metas.push(meta);
    offset = newline + 1;
  }

  return { metas, tornBytes: 0 };
}
