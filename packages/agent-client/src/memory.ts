/**
 * Bot Memory: the files a Bot keeps across sessions, and the passes that clean them.
 *
 * The files live in the Bot's Memory Directory. The index is `MEMORY.md`, and
 * every other Markdown file is a Memory Note. The server states facts only, and
 * a reader writes the labels in its own language, so no text crosses the wire.
 *
 * @module
 */

/** What a memory file is: the index, or a note. */
export type MemoryFileKind = "index" | "note";

/** One file in a Bot's Memory Directory. */
export type MemoryFileEntry = {
  /** Relative path inside the Memory Directory; `MEMORY.md` is the index. */
  path: string;
  kind: MemoryFileKind;
  bytes: number;
  /** When the file last changed, in milliseconds since the epoch. */
  updatedAt: number;
};

/** The body of one memory file. */
export type MemoryFileBody = {
  path: string;
  content: string;
  /** Whether the size budget cut the body. */
  truncated: boolean;
  totalLines: number;
  bytes: number;
};

/** A Bot's Memory Directory and its recent consolidation passes. */
export type BotMemoryState = {
  files: MemoryFileEntry[];
  /** The newest pass, or null when the Bot never ran one. */
  latestConsolidation: MemoryConsolidationRun | null;
  /** The newest passes, newest first. */
  consolidations: MemoryConsolidationRun[];
};

/** Where a consolidation pass spends its tokens. */
export type MemoryConsolidationUsage = {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
};

/** The lifecycle of one consolidation pass. */
export type MemoryConsolidationStatus = "running" | "done" | "failed";

/** What started a consolidation pass. `auto` is reserved for v2. */
export type MemoryConsolidationTrigger = "manual" | "auto";

/** One consolidation pass, as the settings page reports it. */
export type MemoryConsolidationRun = {
  id: string;
  botId: string;
  trigger: MemoryConsolidationTrigger;
  status: MemoryConsolidationStatus;
  /** The Session `Last Activity` cutoff of the previous pass; null on the first. */
  watermarkBefore: number | null;
  /** The cutoff this pass read up to; null until the pass is `done`. */
  watermarkAfter: number | null;
  /** Relative paths this pass added, changed, or removed. */
  changedFiles: string[];
  summary: string | null;
  usage: MemoryConsolidationUsage | null;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
};

/** The most files one memory read may return. */
export const MEMORY_READ_DEFAULT_LIMIT = 400;
export const MEMORY_READ_MAX_LIMIT = 2000;

/** The most lines one `MEMORY.md` snapshot may hold before truncation. */
export const MEMORY_INDEX_MAX_LINES = 200;
/** The most bytes one `MEMORY.md` snapshot may hold before truncation. */
export const MEMORY_INDEX_MAX_BYTES = 25 * 1024;

/** The file that holds the Memory Index. */
export const MEMORY_INDEX_FILE = "MEMORY.md";

/** The id of the instructions section that carries the index. */
export const MEMORY_SECTION_ID = "memory:index";

/** The result of writing one memory file. */
export type MemoryWriteResult = {
  path: string;
  created: boolean;
  bytes: number;
  lines: number;
};

/** The largest transcript page one read may request. */
export const TRANSCRIPT_READ_MAX_TURNS = 20;

/** The most characters one Turn contributes to a transcript read. */
export const TRANSCRIPT_TURN_MAX_CHARS = 2000;

/** The most characters one Turn contributes to the recall index. */
export const TRANSCRIPT_INDEX_MAX_CHARS = 10_000;

/** The tail of a long Turn the recall index keeps: the latest context. */
export const TRANSCRIPT_INDEX_TAIL_CHARS = 2000;

/** The most search hits one query counts. A full count costs one lookup per hit. */
export const TRANSCRIPT_SEARCH_TOTAL_CAP = 200;

/** The most bytes one memory read returns, whatever the line count. */
export const MEMORY_READ_MAX_BYTES = 8 * 1024;

/** The largest Memory Note one write may produce. */
export const MEMORY_NOTE_MAX_BYTES = 256 * 1024;
