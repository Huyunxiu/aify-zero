/**
 * Cross-session Memory: three Markdown scopes, frozen snapshots, and Dreaming runs.
 *
 * Each Memory Scope (`operator`, `bot`, or `project`) holds an optional
 * `PINNED.md` (Pinned Memory), a compact `MEMORY.md` (Memory Index), and
 * free-form topic `.md` files (Memory Notes). The server states facts only, and
 * a reader writes labels in its own language.
 *
 * @module
 */

/** One of the three Memory Scopes. */
export const MEMORY_SCOPES = ["operator", "bot", "project"] as const;
export type MemoryScope = (typeof MEMORY_SCOPES)[number];

/** Canonical scope target for API calls and storage operations. */
export type MemoryScopeRef =
  | { scope: "operator"; scopeId: "operator" }
  | { scope: "bot"; scopeId: string }
  | { scope: "project"; scopeId: string };

/** What a memory file is: pinned rules, the scope index, or a topic note. */
export type MemoryFileKind = "pinned" | "index" | "note";

/** One file in a Memory Scope directory. */
export type MemoryFileEntry = {
  /** Which Memory Scope owns this file. */
  scope: MemoryScope;
  /** Relative path inside the scope directory. */
  path: string;
  kind: MemoryFileKind;
  bytes: number;
  /** When the file last changed, in milliseconds since the epoch. */
  updatedAt: number;
};

/** The body of one memory file. */
export type MemoryFileBody = {
  scope: MemoryScope;
  path: string;
  content: string;
  /** Whether the size budget cut the body. */
  truncated: boolean;
  totalLines: number;
  bytes: number;
};

/** Token shares of one Memory Snapshot across scopes. */
export type MemorySnapshotBreakdown = {
  operatorTokens: number;
  botTokens: number;
  projectTokens: number;
};

/** Where a Dreaming run spends its tokens. */
export type MemoryDreamUsage = {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
};

/** The lifecycle of one Dreaming run. */
export type MemoryDreamStatus = "running" | "done" | "skipped" | "failed";

/** What started a Dreaming run. */
export type MemoryDreamTrigger = "idle" | "pre_compact" | "manual";

/** Scope tag recorded on a Dreaming run (`batch` covers multi-scope idle passes). */
export type MemoryDreamRunScope = MemoryScope | "batch";

/** One Dreaming run, as the settings page reports it. */
export type MemoryDreamRun = {
  id: string;
  scope: MemoryDreamRunScope;
  scopeId: string;
  trigger: MemoryDreamTrigger;
  status: MemoryDreamStatus;
  sessionIds: string[];
  /** Scoped relative paths this run added, changed, or removed. */
  changedFiles: string[];
  modelProviderId: string | null;
  modelId: string | null;
  summary: string | null;
  usage: MemoryDreamUsage | null;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
};

/** One Memory Scope's files and recent Dreaming runs. */
export type MemoryState = {
  scope: MemoryScope;
  scopeId: string;
  files: MemoryFileEntry[];
  latestDream: MemoryDreamRun | null;
  dreams: MemoryDreamRun[];
};

/** The result of writing one memory file. */
export type MemoryWriteResult = {
  scope: MemoryScope;
  path: string;
  created: boolean;
  bytes: number;
  lines: number;
};

/** The result of moving one memory file across scopes or paths. */
export type MemoryMoveResult = {
  fromScope: MemoryScope;
  fromScopeId: string;
  fromPath: string;
  toScope: MemoryScope;
  toScopeId: string;
  toPath: string;
};

/** The file that holds Pinned Memory (Dreaming read-only). */
export const MEMORY_PINNED_FILE = "PINNED.md";

/** The file that holds the Memory Index. */
export const MEMORY_INDEX_FILE = "MEMORY.md";

/** The id of the instructions section that carries the Memory Snapshot. */
export const MEMORY_SECTION_ID = "memory:index";

/** The most lines one memory read may return. */
export const MEMORY_READ_DEFAULT_LIMIT = 400;
export const MEMORY_READ_MAX_LIMIT = 2000;

/** Per-scope caps for top-layer `PINNED.md` + `MEMORY.md` snapshot inclusion. */
export const OPERATOR_INDEX_MAX_LINES = 60;
export const OPERATOR_INDEX_MAX_BYTES = 6 * 1024;
export const BOT_INDEX_MAX_LINES = 80;
export const BOT_INDEX_MAX_BYTES = 8 * 1024;
export const PROJECT_INDEX_MAX_LINES = 120;
export const PROJECT_INDEX_MAX_BYTES = 12 * 1024;

/** Total byte budget across all scopes in one Memory Snapshot. */
export const MEMORY_SNAPSHOT_MAX_BYTES = 24 * 1024;

/** Idle duration after which a session refreshes its frozen Memory Snapshot. */
export const MEMORY_SNAPSHOT_IDLE_REFRESH_MS = 60 * 60 * 1000;

/** The largest transcript page one read may request. */
export const TRANSCRIPT_READ_MAX_TURNS = 20;

/** The most characters one Turn contributes to a transcript read. */
export const TRANSCRIPT_TURN_MAX_CHARS = 2000;

/** The most characters one Turn contributes to the recall index. */
export const TRANSCRIPT_INDEX_MAX_CHARS = 10_000;

/** The tail of a long Turn the recall index keeps: the latest context. */
export const TRANSCRIPT_INDEX_TAIL_CHARS = 2000;

/** The most characters a Turn's tool-action skeleton adds to recall text. */
export const TRANSCRIPT_TOOL_SKELETON_MAX_CHARS = 300;

/** The most search hits one query counts. A full count costs one lookup per hit. */
export const TRANSCRIPT_SEARCH_TOTAL_CAP = 200;

/** The most bytes one memory read returns, whatever the line count. */
export const MEMORY_READ_MAX_BYTES = 8 * 1024;

/** The largest Memory Note one write may produce. */
export const MEMORY_NOTE_MAX_BYTES = 256 * 1024;
