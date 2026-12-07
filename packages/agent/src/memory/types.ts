/**
 * The ports a Bot Memory extension reads.
 *
 * The host owns the files and the transcript index, and this package must not
 * know either. The extension receives these two views: the Markdown files of
 * one Bot, and the cross-session search over that Bot's settled transcripts.
 *
 * @module
 */

/** One file in a Bot's Memory Directory. */
export type MemoryFileInfo = {
  /** Relative path inside the Memory Directory, with forward slashes. */
  path: string;
  /** Whether the file is the `MEMORY.md` index. */
  kind: "index" | "note";
  bytes: number;
  updatedAt: number;
};

/** The body of one memory file, bounded by the caller's page. */
export type MemoryFileView = {
  path: string;
  content: string;
  /** Whether the page cut the body. */
  truncated: boolean;
  totalLines: number;
  bytes: number;
};

/** The result of writing or editing one memory file. */
export type MemoryWriteResult = {
  path: string;
  created: boolean;
  bytes: number;
  lines: number;
};

/** One search hit over settled transcripts. */
export type TranscriptSearchHit = {
  sessionId: string;
  title: string;
  /** When the matched turn settled, in milliseconds since the epoch. */
  at: number;
  role: string;
  snippet: string;
};

/** One page of transcript search hits. */
export type TranscriptSearchPage = {
  hits: TranscriptSearchHit[];
  /** How many hits exist beyond this page. */
  total: number;
};

/** One turn of a historical transcript, as a read returns it. */
export type TranscriptTurnExcerpt = {
  turnId: string;
  role: string;
  at: number;
  text: string;
};

/** One page of a historical transcript. */
export type TranscriptReadPage = {
  title: string;
  turns: TranscriptTurnExcerpt[];
  total: number;
  /** The offset of the next page; null when this page is the last one. */
  nextOffset: number | null;
};

/** The Markdown files of one Bot's Memory Directory. */
export interface MemoryPort {
  /** List every memory file, with `MEMORY.md` first. */
  list(): Promise<MemoryFileInfo[]>;
  /** Read one file, from `offset` (1-based) for at most `limit` lines. */
  read(input: {
    path: string;
    offset?: number;
    limit?: number;
  }): Promise<MemoryFileView>;
  /**
   * The `MEMORY.md` snapshot for one Run, cut to the budget.
   *
   * The extension calls it once in `init`, so a change by a tool reaches the
   * prompt on the next Run and never inside the current one.
   */
  snapshotIndex(): Promise<string | null>;
  write(input: { path: string; content: string }): Promise<MemoryWriteResult>;
  edit(input: {
    path: string;
    oldText: string;
    newText: string;
  }): Promise<{ replacements: number; bytes: number }>;
  remove(input: { path: string }): Promise<{ removed: boolean }>;
}

/** Cross-session recall over one Bot's settled main-session transcripts. */
export interface TranscriptRecallPort {
  search(input: {
    query: string;
    /** Inclusive lower bound, milliseconds since the epoch. */
    from?: number;
    /** Inclusive upper bound, milliseconds since the epoch. */
    to?: number;
    projectId?: string;
    limit?: number;
  }): Promise<TranscriptSearchPage>;
  read(input: {
    sessionId: string;
    offset?: number;
    limit?: number;
  }): Promise<TranscriptReadPage>;
}
