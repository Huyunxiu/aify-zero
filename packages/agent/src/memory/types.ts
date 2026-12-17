/**
 * The ports a scope-aware Memory Extension reads.
 *
 * The host owns the three scope directories (`operator`, `bot`, `project`) and
 * the transcript recall index, and this package depends only on these ports.
 *
 * @module
 */

import type {
  MemoryFileBody,
  MemoryFileEntry,
  MemoryScope,
  MemoryWriteResult,
  TranscriptSearchHit,
  TranscriptTurnExcerpt,
} from "@workspace/agent-client";

/** Scope-aware Markdown Memory port supplied by a Memory Adapter. */
export interface MemoryPort {
  /** Which Memory Scopes are active for this session (`project` only when attached). */
  readonly scopes: readonly MemoryScope[];
  /** List files across all active scopes or inside one scope. */
  list(input?: {
    scope?: MemoryScope;
    scopeId?: string;
  }): Promise<(MemoryFileEntry & { scopeId: string })[]>;
  /** Read one file from `offset` (1-based) for at most `limit` lines. */
  read(input: {
    scope?: MemoryScope;
    scopeId?: string;
    path: string;
    offset?: number;
    limit?: number;
  }): Promise<MemoryFileBody>;
  /**
   * Return the frozen Memory Snapshot text for this session, or null if empty.
   *
   * Called once in `init`; writes during a Run never mutate the active prompt.
   */
  snapshot(input: { instructionsDigest: string }): Promise<string | null>;
  write(input: {
    scope?: MemoryScope;
    scopeId?: string;
    path: string;
    content: string;
  }): Promise<MemoryWriteResult>;
  edit(input: {
    scope?: MemoryScope;
    scopeId?: string;
    path: string;
    oldText: string;
    newText: string;
  }): Promise<{ scope: MemoryScope; replacements: number; bytes: number }>;
  remove(input: {
    scope?: MemoryScope;
    scopeId?: string;
    path: string;
  }): Promise<{ scope: MemoryScope; removed: boolean }>;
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

/** Cross-session recall over settled main-session transcripts. */
export interface TranscriptRecallPort {
  search(input: {
    query: string;
    scope?: "bot" | "project";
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
