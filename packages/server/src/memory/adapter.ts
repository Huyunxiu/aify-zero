/**
 * The swappable Memory Adapter boundary between host orchestration and a
 * concrete cross-session Memory implementation.
 *
 * Core session, runner, and store modules depend only on this interface and
 * never import a concrete adapter directory directly.
 *
 * @module
 */

import type { Extension, SessionKind } from "@workspace/agent";
import { MEMORY_NOTE_MAX_BYTES } from "@workspace/agent-client";
import type {
  MemoryDreamRun,
  MemoryDreamRunScope,
  MemoryDreamTrigger,
  MemoryFileBody,
  MemoryMoveResult,
  MemoryScope,
  MemoryScopeRef,
  MemorySnapshotBreakdown,
  MemoryState,
  MemoryWriteResult,
} from "@workspace/agent-client";

/** The requested memory file does not exist. */
export class MemoryFileNotFoundError extends Error {
  constructor(path: string) {
    super(`Memory file not found: ${path}`);
    this.name = "MemoryFileNotFoundError";
  }
}

/** The requested write exceeds the single-note byte cap. */
export class MemoryFileTooLargeError extends Error {
  constructor(path: string, bytes: number) {
    super(
      `The memory file ${path} would be ${bytes} bytes; the limit is ${MEMORY_NOTE_MAX_BYTES}.`
    );
    this.name = "MemoryFileTooLargeError";
  }
}

/** The requested create or move destination already exists. */
export class MemoryFileExistsError extends Error {
  readonly path: string;

  constructor(path: string) {
    super(`Memory file already exists: ${path}`);
    this.name = "MemoryFileExistsError";
    this.path = path;
  }
}

/** Another Dreaming run is already active for the requested scope. */
export class MemoryDreamBusyError extends Error {
  readonly scope: MemoryDreamRunScope;
  readonly scopeId: string;

  constructor(scope: MemoryDreamRunScope, scopeId: string) {
    super(`Another Dreaming run is already active for ${scope}/${scopeId}.`);
    this.name = "MemoryDreamBusyError";
    this.scope = scope;
    this.scopeId = scopeId;
  }
}

/** No model is configured for Dreaming. */
export class MemoryModelNotFoundError extends Error {
  constructor() {
    super("No model is configured for Dreaming.");
    this.name = "MemoryModelNotFoundError";
  }
}

/** Dreaming attempted to write, edit, or delete `PINNED.md`. */
export class PinnedMemoryProtectedError extends Error {
  readonly scope: MemoryScope;
  readonly path: string;

  constructor(scope: MemoryScope, path: string) {
    super(`Pinned memory (${scope}/${path}) cannot be modified by Dreaming.`);
    this.name = "PinnedMemoryProtectedError";
    this.scope = scope;
    this.path = path;
  }
}

/** Session context passed to a Memory Adapter when assembling one Run. */
export interface MemoryMountInput {
  readonly sessionId: string;
  readonly botId: string;
  readonly projectId?: string;
  readonly kind: SessionKind;
  readonly mode: "read" | "write";
  readonly caller: "main" | "dream";
  readonly parentSessionId?: string;
  /** Digest of upstream prompt sections so upstream changes free-ride a refresh. */
  readonly prefixDigest: string;
  /** The exact Memory scopes a Dreaming batch may use instead of the host's. */
  readonly memoryScopes?: readonly MemoryScopeRef[];
  /** Whether Memory is enabled in global settings. */
  readonly enabled: boolean;
}

/** Pure host lifecycle events emitted independently of any Memory engine. */
export type MemoryLifecycleEvent =
  | {
      readonly type: "session.idle";
      readonly sessionId: string;
    }
  | {
      readonly type: "session.pre_compact";
      readonly sessionId: string;
    }
  | {
      readonly type: "session.forked";
      readonly sessionId: string;
      readonly parentSessionId: string;
      readonly forkTurnSeq: number;
    }
  | {
      readonly type: "session.promoted";
      readonly sessionId: string;
      readonly forkTurnSeq: number;
    }
  | {
      readonly type: "session.deleted";
      readonly sessionId: string;
    };

/** Host-facing contract for any cross-session Memory implementation. */
export interface MemoryAdapter {
  readonly id: string;

  /** Build the Extension for one session Run, or null when disabled. */
  mountSession(input: MemoryMountInput): Promise<Extension | null>;

  /** Receive one neutral host lifecycle event. */
  onLifecycleEvent(event: MemoryLifecycleEvent): Promise<void> | void;

  /** Read the stored snapshot breakdown for Context Breakdown rendering. */
  getSessionSnapshotBreakdown(
    sessionId: string
  ): Promise<MemorySnapshotBreakdown | null>;

  /** Trigger a Dreaming pass manually or programmatically. */
  triggerDreaming(input?: {
    scope?: MemoryScope;
    scopeId?: string;
    trigger?: MemoryDreamTrigger;
  }): Promise<MemoryDreamRun | null>;

  /** List recent Dreaming runs. */
  listDreamingRuns(input?: {
    scope?: MemoryScope;
    scopeId?: string;
    limit?: number;
  }): Promise<MemoryDreamRun[]>;

  /** Export one scope (or all scopes) as readable Markdown. */
  exportMarkdown(input?: {
    scope?: MemoryScope;
    scopeId?: string;
  }): Promise<string>;

  /** Read the current state of one scope for the settings UI. */
  getScopeState(ref: MemoryScopeRef): Promise<MemoryState>;

  /** Read one whole file in a scope for the settings UI. */
  readScopeFile(ref: MemoryScopeRef, path: string): Promise<MemoryFileBody>;

  /** Create or replace one file in a scope from the settings UI. */
  writeScopeFile(
    ref: MemoryScopeRef,
    path: string,
    content: string,
    options?: { createOnly?: boolean }
  ): Promise<MemoryWriteResult>;

  /** Delete one file in a scope from the settings UI. */
  deleteScopeFile(
    ref: MemoryScopeRef,
    path: string
  ): Promise<{ path: string; removed: boolean }>;

  /** Move one file across scopes or paths from the settings UI. */
  moveScopeFile(input: {
    from: MemoryScopeRef;
    fromPath: string;
    to: MemoryScopeRef;
    toPath?: string;
  }): Promise<MemoryMoveResult>;

  /** Start background schedulers owned by this adapter. */
  start(): void;

  /** Stop background schedulers and wait for in-flight passes. */
  stop(): Promise<void>;
}
