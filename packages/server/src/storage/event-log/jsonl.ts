import {
  appendFile,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  stat,
  truncate,
  unlink,
} from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";

import type {
  SessionEventInput,
  SessionEventRecord,
} from "@workspace/agent-client";
import { logger } from "@workspace/shared/logger";

import type { SessionLocks } from "../session-lock";
import {
  CorruptEventLogError,
  decodeEventLine,
  encodeEventLine,
  EVENT_LOG_COLD_FILE,
  EVENT_LOG_FILE,
  EVENT_LOG_TEMP_SUFFIX,
  scanEventBuffer,
} from "./codec";
import type { EventLineMeta as Meta } from "./codec";
import {
  COLD_CACHE_LIMIT,
  COLD_COMPRESS_LEVEL,
  COLD_COMPRESS_MIN_BYTES,
  HOT_INDEX_LIMIT,
} from "./types";
import type {
  ColdEventLog,
  LatestStepSnapshot,
  RunFact,
  StepPositionPage,
} from "./types";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const zstdCompress = promisify(zlib.zstdCompress);
const zstdDecompress = promisify(zlib.zstdDecompress);

/**
 * The facts a write needs in constant time.
 *
 * The per-line list answers a list read. These maps answer the questions that
 * every step write asks: how many settlements a step holds, which position a
 * new step takes, and which line holds a step's latest snapshot. They are
 * rebuilt with the index and updated by every append, so a long session pays
 * one map lookup per step instead of one scan.
 */
type SessionIndex = {
  /** One step's settlement count, for the step bound. */
  settles: Map<string, number>;
  /** The latest snapshot of one step, keyed by turn and step. */
  latestStep: Map<string, Meta>;
  /** The latest snapshot of one step id, for the run that wrote it. */
  latestStepById: Map<string, Meta>;
  /** The largest position in one turn. */
  maxStepSeq: Map<string, number>;
  /** The latest settlement of one turn. */
  turnSettle: Map<string, Meta>;
  /** The newest compaction fact of one turn. */
  compactionByTurn: Map<string, Meta>;
};

/** The index of one hot file: its per-line metadata, and its size in bytes. */
type HotState = {
  kind: "hot";
  metas: Meta[];
  index: SessionIndex;
  size: number;
};

/** The index of one cold file: its per-line metadata, and its decompressed text. */
type ColdState = {
  kind: "cold";
  metas: Meta[];
  index: SessionIndex;
  bytes: Buffer;
};

/** A session whose event file does not exist yet. */
type AbsentState = { kind: "absent"; metas: []; index: SessionIndex };

type SessionState = HotState | ColdState | AbsentState;

const ABSENT: AbsentState = {
  kind: "absent",
  metas: [],
  index: emptyIndex(),
};

/** Whether one line is a run boundary that a reader counts. */
const isRunFact = (meta: Meta): meta is Meta & { type: RunFact["type"] } =>
  meta.type === "run.start" || meta.type === "run.end";

/** The key that names one step inside one turn. */
const stepKeyOf = (turnId: string, stepId: string): string =>
  `${turnId}\u0000${stepId}`;

/** The empty index of a session that holds no line. */
function emptyIndex(): SessionIndex {
  return {
    settles: new Map(),
    latestStep: new Map(),
    latestStepById: new Map(),
    maxStepSeq: new Map(),
    turnSettle: new Map(),
    compactionByTurn: new Map(),
  };
}

/** Add one line to the index of its session. */
function applyMeta(index: SessionIndex, meta: Meta): void {
  if (meta.unsupported) {
    return;
  }

  if (meta.type === "step.settle") {
    if (meta.stepId !== undefined) {
      index.settles.set(meta.stepId, (index.settles.get(meta.stepId) ?? 0) + 1);
      index.latestStepById.set(meta.stepId, meta);
    }
    if (
      meta.turnId !== undefined &&
      meta.stepId !== undefined &&
      meta.stepSeq !== undefined
    ) {
      index.latestStep.set(stepKeyOf(meta.turnId, meta.stepId), meta);
      index.maxStepSeq.set(
        meta.turnId,
        Math.max(index.maxStepSeq.get(meta.turnId) ?? -1, meta.stepSeq)
      );
    }
    if (meta.isCompaction && meta.turnId !== undefined) {
      index.compactionByTurn.set(meta.turnId, meta);
    }
  }

  if (meta.type === "turn.settle" && meta.turnId !== undefined) {
    index.turnSettle.set(meta.turnId, meta);
  }
}

/** Build the index of one scanned session. */
function indexOf(metas: readonly Meta[]): SessionIndex {
  const index = emptyIndex();
  for (const meta of metas) {
    applyMeta(index, meta);
  }
  return index;
}

export type JsonlEventLogOptions = {
  /** The directory that one session owns. */
  readonly sessionDirOf: (sessionId: string) => string;
  /** The lock registry that the store write paths share. */
  readonly locks: SessionLocks;
  /** The number of hot indexes to keep in memory. */
  readonly hotLimit?: number;
  /** The number of cold files to keep decompressed in memory. */
  readonly coldLimit?: number;
};

/** The object name a temporary file takes before an atomic replace. */
const temporaryFileOf = (name: string): string =>
  `${name}${EVENT_LOG_TEMP_SUFFIX}`;

/** Whether a name is one of the two files whose replace leaves a temporary copy. */
const isTemporaryLogFile = (name: string): boolean =>
  name === temporaryFileOf(EVENT_LOG_FILE) ||
  name === temporaryFileOf(EVENT_LOG_COLD_FILE);

/** Whether one error says that a path does not exist. */
function isMissing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

/** Remove one file, and accept that another writer already removed it. */
async function removeIfPresent(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if (!isMissing(error)) {
      throw error;
    }
  }
}

/**
 * The Session Event Log as one JSONL file per session.
 *
 * A hot session holds `events.jsonl`, and a cold one holds `events.jsonl.zst`
 * beside its other files. An append is one complete line in the page cache, so
 * a crash cannot lose a line that its `seq` already numbers. A read opens the
 * file once, reads the exact byte ranges it needs, and never asks for a body
 * that the caller did not name.
 *
 * The in-memory index holds one entry per line and no body. It is built on the
 * first read of a session and extended on every append, so a page of a long
 * session costs one open and one read per step, not a scan of the file.
 */
export class JsonlEventLog implements ColdEventLog {
  readonly #locks: SessionLocks;
  readonly #sessionDirOf: (sessionId: string) => string;
  readonly #hotLimit: number;
  readonly #coldLimit: number;
  readonly #hot = new Map<string, HotState>();
  readonly #cold = new Map<string, ColdState>();

  constructor(options: JsonlEventLogOptions) {
    this.#locks = options.locks;
    this.#sessionDirOf = options.sessionDirOf;
    this.#hotLimit = options.hotLimit ?? HOT_INDEX_LIMIT;
    this.#coldLimit = options.coldLimit ?? COLD_CACHE_LIMIT;
  }

  async append(input: {
    sessionId: string;
    event: SessionEventInput;
  }): Promise<number> {
    const { sessionId, event } = input;

    return await this.#locks.run(sessionId, async () => {
      const state = await this.#stateOf(sessionId);
      const hot =
        state.kind === "cold"
          ? await this.#unseal(sessionId, state)
          : state.kind === "hot"
            ? state
            : {
                kind: "hot" as const,
                metas: [],
                index: emptyIndex(),
                size: 0,
              };

      const seq = (hot.metas.at(-1)?.seq ?? 0) + 1;
      // The line is encoded before any byte lands, so a payload that JSON
      // cannot hold leaves the file and the index untouched.
      const line = encodeEventLine(seq, event);
      const bytes = Buffer.from(line, "utf-8");
      await mkdir(this.#sessionDirOf(sessionId), { recursive: true });
      await appendFile(this.#hotPath(sessionId), bytes);

      const appended = decodeEventLine(
        sessionId,
        line.slice(0, -1),
        hot.size,
        bytes.length
      );
      hot.metas.push(appended.meta);
      applyMeta(hot.index, appended.meta);
      hot.size += bytes.length;
      this.#rememberHot(sessionId, hot);

      return seq;
    });
  }

  async readSession(sessionId: string): Promise<SessionEventRecord[]> {
    return await this.#locks.run(sessionId, async () => {
      const state = await this.#stateOf(sessionId);
      return await this.#recordsOf(sessionId, state, this.#supported(state));
    });
  }

  async readTimeline(input: {
    sessionId: string;
    afterSeq?: number;
    limit: number;
  }): Promise<SessionEventRecord[]> {
    const { sessionId, afterSeq, limit } = input;

    return await this.#locks.run(sessionId, async () => {
      const state = await this.#stateOf(sessionId);
      const after = afterSeq ?? 0;
      const page = this.#supported(state)
        .filter((meta) => meta.seq > after)
        .slice(0, limit);

      return await this.#recordsOf(sessionId, state, page);
    });
  }

  async readStepEvents(input: {
    sessionId: string;
    turnIds: readonly string[];
  }): Promise<SessionEventRecord[]> {
    const { sessionId, turnIds } = input;
    const wanted = new Set(turnIds);

    return await this.#locks.run(sessionId, async () => {
      const state = await this.#stateOf(sessionId);
      const events = this.#supported(state).filter(
        (meta) =>
          meta.type === "step.settle" &&
          meta.turnId !== undefined &&
          wanted.has(meta.turnId)
      );

      return await this.#recordsOf(sessionId, state, events);
    });
  }

  async readStepSnapshots(input: {
    sessionId: string;
    turnId: string;
    stepSeqs: readonly number[];
  }): Promise<SessionEventRecord[]> {
    const { sessionId, turnId, stepSeqs } = input;
    const wanted = new Set(stepSeqs);

    return await this.#locks.run(sessionId, async () => {
      const state = await this.#stateOf(sessionId);
      const events = this.#supported(state).filter(
        (meta) =>
          meta.type === "step.settle" &&
          meta.turnId === turnId &&
          meta.stepSeq !== undefined &&
          wanted.has(meta.stepSeq)
      );

      return await this.#recordsOf(sessionId, state, events);
    });
  }

  async readStepPositions(input: {
    sessionId: string;
    turnId: string;
    beforeStepSeq?: number;
    afterStepSeq?: number;
    limit: number;
  }): Promise<StepPositionPage> {
    const { sessionId, turnId, beforeStepSeq, afterStepSeq, limit } = input;
    const forward = afterStepSeq !== undefined;

    return await this.#locks.run(sessionId, async () => {
      const state = await this.#stateOf(sessionId);
      const positions = new Set<number>();

      for (const meta of this.#supported(state)) {
        if (meta.type !== "step.settle") {
          continue;
        }
        if (meta.turnId !== turnId || meta.stepSeq === undefined) {
          continue;
        }
        if (
          forward
            ? afterStepSeq !== undefined && meta.stepSeq <= afterStepSeq
            : beforeStepSeq !== undefined && meta.stepSeq >= beforeStepSeq
        ) {
          continue;
        }
        positions.add(meta.stepSeq);
      }

      const ordered = [...positions].toSorted((left, right) =>
        forward ? left - right : right - left
      );

      return {
        stepSeqs: ordered.slice(0, limit),
        hasMore: ordered.length > limit,
      };
    });
  }

  async readLatestStepSnapshot(input: {
    sessionId: string;
    turnId: string;
    stepId: string;
  }): Promise<LatestStepSnapshot | null> {
    const { sessionId, turnId, stepId } = input;

    return await this.#locks.run(sessionId, async () => {
      const state = await this.#stateOf(sessionId);
      const meta = state.index.latestStep.get(stepKeyOf(turnId, stepId));
      if (meta === undefined || meta.stepSeq === undefined) {
        return null;
      }

      const record = await this.#recordOf(sessionId, state, meta);
      const step = (
        record.payload as { step?: LatestStepSnapshot["step"] } | null
      )?.step;
      if (step === undefined) {
        return null;
      }

      return { seq: meta.seq, stepSeq: meta.stepSeq, step };
    });
  }

  async countStepSettles(input: {
    sessionId: string;
    stepId: string;
  }): Promise<number> {
    const { sessionId, stepId } = input;

    return await this.#locks.run(sessionId, async () => {
      const state = await this.#stateOf(sessionId);
      return state.index.settles.get(stepId) ?? 0;
    });
  }

  async nextStepSeq(input: {
    sessionId: string;
    turnId: string;
  }): Promise<number> {
    const { sessionId, turnId } = input;

    return await this.#locks.run(sessionId, async () => {
      const state = await this.#stateOf(sessionId);
      return (state.index.maxStepSeq.get(turnId) ?? -1) + 1;
    });
  }

  async readStepRunId(input: {
    sessionId: string;
    stepId: string;
  }): Promise<string | null> {
    const { sessionId, stepId } = input;

    return await this.#locks.run(sessionId, async () => {
      const state = await this.#stateOf(sessionId);
      return state.index.latestStepById.get(stepId)?.runId ?? null;
    });
  }

  async readLatestTurnSettle(input: {
    sessionId: string;
    turnId: string;
  }): Promise<unknown> {
    const { sessionId, turnId } = input;

    return await this.#locks.run(sessionId, async () => {
      const state = await this.#stateOf(sessionId);
      const meta = state.index.turnSettle.get(turnId);
      if (meta === undefined) {
        return;
      }
      const record = await this.#recordOf(sessionId, state, meta);
      return record.payload;
    });
  }

  async readRunFacts(sessionId: string): Promise<RunFact[]> {
    return await this.#locks.run(sessionId, async () => {
      const state = await this.#stateOf(sessionId);
      return this.#supported(state)
        .filter(isRunFact)
        .map((meta) => ({
          type: meta.type,
          runId: meta.runId ?? null,
          at: meta.at,
        }));
    });
  }

  async hasRunEnd(input: {
    sessionId: string;
    runId: string;
  }): Promise<boolean> {
    const { sessionId, runId } = input;

    return await this.#locks.run(sessionId, async () => {
      const state = await this.#stateOf(sessionId);
      return this.#supported(state).some(
        (meta) => meta.type === "run.end" && meta.runId === runId
      );
    });
  }

  async readLatestCompaction(input: {
    sessionId: string;
    turnIds: readonly string[];
  }): Promise<unknown> {
    const { sessionId, turnIds } = input;
    const wanted = new Set(turnIds);

    return await this.#locks.run(sessionId, async () => {
      const state = await this.#stateOf(sessionId);
      let meta: Meta | undefined;
      for (const turnId of wanted) {
        const candidate = state.index.compactionByTurn.get(turnId);
        if (
          candidate !== undefined &&
          (meta === undefined || candidate.seq > meta.seq)
        ) {
          meta = candidate;
        }
      }
      if (meta === undefined) {
        return;
      }
      const record = await this.#recordOf(sessionId, state, meta);
      return record.payload;
    });
  }

  async seal(input: {
    sessionId: string;
    idleDays: number;
    now: number;
  }): Promise<boolean> {
    const { sessionId, idleDays, now } = input;
    if (idleDays <= 0) {
      return false;
    }

    return await this.#locks.run(sessionId, async () => {
      const state = await this.#stateOf(sessionId);
      if (state.kind !== "hot" || state.size < COLD_COMPRESS_MIN_BYTES) {
        return false;
      }

      const path = this.#hotPath(sessionId);
      const info = await stat(path);
      if (now - info.mtimeMs < idleDays * DAY_MS) {
        return false;
      }

      const bytes = await readFile(path);
      const compressed = await zstdCompress(bytes, {
        params: {
          [zlib.constants.ZSTD_c_compressionLevel]: COLD_COMPRESS_LEVEL,
        },
      });
      await this.#writeAtomically(this.#coldPath(sessionId), compressed);
      await unlink(path);

      this.#hot.delete(sessionId);
      this.#rememberCold(sessionId, {
        kind: "cold",
        metas: state.metas,
        index: state.index,
        bytes,
      });

      return true;
    });
  }

  /** The path of one session's hot file. */
  #hotPath(sessionId: string): string {
    return join(this.#sessionDirOf(sessionId), EVENT_LOG_FILE);
  }

  /** The path of one session's cold file. */
  #coldPath(sessionId: string): string {
    return join(this.#sessionDirOf(sessionId), EVENT_LOG_COLD_FILE);
  }

  /** The facts of one state that this build can read. */
  #supported(state: SessionState): Meta[] {
    return state.metas.filter((meta) => !meta.unsupported);
  }

  /** Read the index of one session, or build it from its files. */
  async #stateOf(sessionId: string): Promise<SessionState> {
    const hot = this.#touch(this.#hot, sessionId);
    if (hot !== undefined) {
      return hot;
    }
    const cold = this.#touch(this.#cold, sessionId);
    if (cold !== undefined) {
      return cold;
    }

    await this.#removeLeftovers(sessionId);

    const scannedHot = await this.#scanHot(sessionId);
    if (scannedHot !== undefined) {
      this.#rememberHot(sessionId, scannedHot);
      return scannedHot;
    }

    const scannedCold = await this.#scanCold(sessionId);
    if (scannedCold !== undefined) {
      this.#rememberCold(sessionId, scannedCold);
      return scannedCold;
    }

    return ABSENT;
  }

  /**
   * Remove what an interrupted transition left.
   *
   * A hot file is authoritative: if both files exist, the cold one is the
   * leftover of a seal that stopped after the rename. A `*.tmp` file is the
   * half of an atomic write that never landed.
   */
  async #removeLeftovers(sessionId: string): Promise<void> {
    const dir = this.#sessionDirOf(sessionId);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      if (isMissing(error)) {
        return;
      }
      throw error;
    }

    for (const name of names.filter(isTemporaryLogFile)) {
      await removeIfPresent(join(dir, name));
    }

    if (names.includes(EVENT_LOG_FILE) && names.includes(EVENT_LOG_COLD_FILE)) {
      logger.warn(
        `[event-log] removed a redundant cold file of session ${sessionId}`
      );
      await removeIfPresent(join(dir, EVENT_LOG_COLD_FILE));
    }
  }

  /** Build the index of one hot file, and truncate a torn last line. */
  async #scanHot(sessionId: string): Promise<HotState | undefined> {
    const path = this.#hotPath(sessionId);
    let bytes: Buffer;
    try {
      bytes = await readFile(path);
    } catch (error) {
      if (isMissing(error)) {
        return;
      }
      throw error;
    }

    const { metas, tornBytes } = scanEventBuffer(sessionId, bytes);
    if (tornBytes > 0) {
      logger.warn(
        `[event-log] truncated ${tornBytes} torn byte(s) at the end of session ${sessionId}`
      );
      await truncate(path, bytes.length - tornBytes);
    }

    return {
      kind: "hot",
      metas,
      index: indexOf(metas),
      size: bytes.length - tornBytes,
    };
  }

  /** Build the index of one cold file. A cold file is never rewritten. */
  async #scanCold(sessionId: string): Promise<ColdState | undefined> {
    const path = this.#coldPath(sessionId);
    let compressed: Buffer;
    try {
      compressed = await readFile(path);
    } catch (error) {
      if (isMissing(error)) {
        return;
      }
      throw error;
    }

    let bytes: Buffer;
    try {
      bytes = await zstdDecompress(compressed);
    } catch (error) {
      throw new CorruptEventLogError(
        sessionId,
        `the cold file does not decompress: ${String(error)}`
      );
    }

    const { tornBytes, metas } = scanEventBuffer(sessionId, bytes);
    if (tornBytes > 0) {
      throw new CorruptEventLogError(
        sessionId,
        "the cold file ends with a partial line"
      );
    }

    return { kind: "cold", metas, index: indexOf(metas), bytes };
  }

  /** Turn one hot state into a cold one, and delete its hot file. */
  async #unseal(sessionId: string, cold: ColdState): Promise<HotState> {
    await this.#writeAtomically(this.#hotPath(sessionId), cold.bytes);
    await removeIfPresent(this.#coldPath(sessionId));

    const hot: HotState = {
      kind: "hot",
      metas: cold.metas,
      index: cold.index,
      size: cold.bytes.length,
    };
    this.#cold.delete(sessionId);
    this.#rememberHot(sessionId, hot);

    return hot;
  }

  /** Write one file in a way that a crash cannot leave half of it. */
  async #writeAtomically(path: string, bytes: Buffer): Promise<void> {
    const handle = await open(path + EVENT_LOG_TEMP_SUFFIX, "w");
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(path + EVENT_LOG_TEMP_SUFFIX, path);
  }

  /** Read the named lines of one state as protocol records. */
  async #recordsOf(
    sessionId: string,
    state: SessionState,
    metas: readonly Meta[]
  ): Promise<SessionEventRecord[]> {
    if (metas.length === 0 || state.kind === "absent") {
      return [];
    }

    if (state.kind === "cold") {
      return metas.map(
        (meta) =>
          decodeEventLine(
            sessionId,
            state.bytes.toString(
              "utf-8",
              meta.offset,
              meta.offset + meta.length - 1
            ),
            meta.offset,
            meta.length
          ).record
      );
    }

    const handle = await open(this.#hotPath(sessionId), "r");
    try {
      const records: SessionEventRecord[] = [];
      for (const meta of metas) {
        const bytes = Buffer.allocUnsafe(meta.length);
        const read = await handle.read(bytes, 0, meta.length, meta.offset);
        records.push(
          decodeEventLine(
            sessionId,
            bytes.toString("utf-8", 0, Math.max(0, read.bytesRead - 1)),
            meta.offset,
            meta.length
          ).record
        );
      }
      return records;
    } finally {
      await handle.close();
    }
  }

  /** Read one named line of one state as a protocol record. */
  async #recordOf(
    sessionId: string,
    state: SessionState,
    meta: Meta
  ): Promise<SessionEventRecord> {
    const [record] = await this.#recordsOf(sessionId, state, [meta]);
    if (record === undefined) {
      throw new CorruptEventLogError(
        sessionId,
        `line ${meta.seq} is not readable`
      );
    }
    return record;
  }

  /** Read one entry and move it to the newest place in the LRU order. */
  #touch<T>(map: Map<string, T>, sessionId: string): T | undefined {
    const found = map.get(sessionId);
    if (found === undefined) {
      return;
    }
    map.delete(sessionId);
    map.set(sessionId, found);
    return found;
  }

  /** Remember one hot index and drop the oldest when the cache is full. */
  #rememberHot(sessionId: string, state: HotState): void {
    this.#cold.delete(sessionId);
    this.#remember(this.#hot, sessionId, state, this.#hotLimit);
  }

  /** Remember one cold file and drop the oldest when the cache is full. */
  #rememberCold(sessionId: string, state: ColdState): void {
    this.#hot.delete(sessionId);
    this.#remember(this.#cold, sessionId, state, this.#coldLimit);
  }

  /** Put one entry at the newest place of an LRU map. */
  #remember<T>(
    map: Map<string, T>,
    key: string,
    value: T,
    limit: number
  ): void {
    map.delete(key);
    map.set(key, value);

    while (map.size > limit) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) {
        return;
      }
      map.delete(oldest);
    }
  }
}
