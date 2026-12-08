/**
 * The ports a Bot Memory extension reads.
 *
 * The host owns the files and the transcript index, and this package must not
 * know either. The extension receives these two views: the Markdown files of
 * one Bot, and the cross-session search over that Bot's settled transcripts.
 *
 * @module
 */

import type {
  MemoryFileBody,
  MemoryFileEntry,
  MemoryWriteResult,
  TranscriptSearchHit,
  TranscriptTurnExcerpt,
} from "@workspace/agent-client";

/** The Markdown files of one Bot's Memory Directory. */
export interface MemoryPort {
  /** List every memory file, with `MEMORY.md` first. */
  list(): Promise<MemoryFileEntry[]>;
  /** Read one file, from `offset` (1-based) for at most `limit` lines. */
  read(input: {
    path: string;
    offset?: number;
    limit?: number;
  }): Promise<MemoryFileBody>;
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

/** One page of transcript search hits. */
export type TranscriptSearchPage = {
  hits: TranscriptSearchHit[];
  /** How many hits exist beyond this page. */
  total: number;
};

/** One page of a historical transcript. */
export type TranscriptReadPage = {
  title: string;
  turns: TranscriptTurnExcerpt[];
  total: number;
  nextOffset: number | null;
};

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
