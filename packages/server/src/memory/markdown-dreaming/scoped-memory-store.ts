/**
 * Three-scope host-side Markdown Memory store (`operator`, `bot`, `project`).
 *
 * Every path is relative, ends in `.md`, and resolves inside its scope root
 * after following symlinks. Writes land atomically via a temporary file rename
 * inside the same directory, and mutations serialize per `(scope, scopeId)`
 * queue. When `caller === "dream"`, any write, edit, or delete targeting
 * `PINNED.md` is rejected in code.
 *
 * @module
 */

import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import {
  BOT_INDEX_MAX_BYTES,
  BOT_INDEX_MAX_LINES,
  MEMORY_INDEX_FILE,
  MEMORY_NOTE_MAX_BYTES,
  MEMORY_PINNED_FILE,
  MEMORY_READ_DEFAULT_LIMIT,
  MEMORY_READ_MAX_BYTES,
  MEMORY_READ_MAX_LIMIT,
  MEMORY_SNAPSHOT_MAX_BYTES,
  OPERATOR_INDEX_MAX_BYTES,
  OPERATOR_INDEX_MAX_LINES,
  PROJECT_INDEX_MAX_BYTES,
  PROJECT_INDEX_MAX_LINES,
} from "@workspace/agent-client";
import type {
  MemoryFileBody,
  MemoryFileEntry,
  MemoryFileKind,
  MemoryMoveResult,
  MemoryScope,
  MemoryScopeRef,
  MemorySnapshotBreakdown,
  MemoryWriteResult,
} from "@workspace/agent-client";

import type { DataPaths } from "../../config";
import { serialQueueForKey } from "./serial-queue";
import type { SerialQueue } from "./serial-queue";

/** Who initiated a mutating call; Dreaming is barred from changing `PINNED.md`. */
export type MemoryWriteCaller = "main" | "dream" | "operator";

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

const TRUNCATION_NOTICE =
  "[This Memory Index reached its size budget. Move details into Memory Notes and keep MEMORY.md a short map.]";

const SCOPE_BUDGETS: Record<
  MemoryScope,
  { readonly maxLines: number; readonly maxBytes: number }
> = {
  operator: {
    maxLines: OPERATOR_INDEX_MAX_LINES,
    maxBytes: OPERATOR_INDEX_MAX_BYTES,
  },
  bot: {
    maxLines: BOT_INDEX_MAX_LINES,
    maxBytes: BOT_INDEX_MAX_BYTES,
  },
  project: {
    maxLines: PROJECT_INDEX_MAX_LINES,
    maxBytes: PROJECT_INDEX_MAX_BYTES,
  },
};

/** Canonical key for one Memory Scope reference. */
export function scopeKey(ref: MemoryScopeRef): string {
  return `${ref.scope}:${ref.scopeId}`;
}

/** Classify one normalized relative path inside a scope directory. */
function classifyMemoryFile(relPath: string): MemoryFileKind {
  if (relPath === MEMORY_PINNED_FILE) {
    return "pinned";
  }
  if (relPath === MEMORY_INDEX_FILE) {
    return "index";
  }
  return "note";
}

/** Sort rank so `PINNED.md` comes first, then `MEMORY.md`, then notes. */
function kindRank(kind: MemoryFileKind): number {
  if (kind === "pinned") {
    return 0;
  }
  if (kind === "index") {
    return 1;
  }
  return 2;
}

/** Validate and normalize one relative `.md` path. */
function assertMemoryPath(relPath: string): string {
  if (typeof relPath !== "string" || relPath.trim().length === 0) {
    throw new Error("A memory path is required.");
  }
  if (relPath.includes("\u0000") || relPath.includes("\\")) {
    throw new Error(
      "A memory path uses forward slashes and no control characters."
    );
  }
  if (isAbsolute(relPath)) {
    throw new Error("A memory path must be relative to its Memory Scope.");
  }

  const normalized = relPath.replace(/\/+/gu, "/").replace(/^\.\//u, "");

  if (!normalized.toLowerCase().endsWith(".md")) {
    throw new Error("A memory file name must end in .md.");
  }
  if (
    normalized.split("/").some((segment) => segment === ".." || segment === ".")
  ) {
    throw new Error("A memory path must stay inside its Memory Scope.");
  }

  return normalized;
}

/** Return the nearest existing ancestor of `target` up to `root`. */
function nearestExistingAncestor(target: string, root: string): string {
  let current = target;
  while (current !== root && current.length > root.length) {
    if (existsSync(current)) {
      return current;
    }
    current = dirname(current);
  }
  return root;
}

/** Cut text to a UTF-8 byte budget without splitting a code point. */
function cutToBytes(text: string, limit: number): string {
  let used = 0;
  let kept = "";

  for (const character of text) {
    const size = Buffer.byteLength(character, "utf-8");
    if (used + size > limit) {
      break;
    }
    kept += character;
    used += size;
  }

  return kept;
}

/** Stable lightweight hash for before/after file change detection. */
function hashText(text: string): string {
  let hash = 2_166_136_261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.codePointAt(index) ?? 0;
    hash = Math.imul(hash, 16_777_619);
  }
  return Math.abs(hash).toString(16);
}

/** Estimate tokens roughly (4 bytes per token) for snapshot breakdown shares. */
function estimateSnapshotTokens(text: string): number {
  if (text.length === 0) {
    return 0;
  }
  return Math.max(1, Math.ceil(Buffer.byteLength(text, "utf-8") / 4));
}

/** Cut one file body to line and byte budgets on whole-line boundaries. */
function cutIndexBody(
  body: string,
  budget: { maxLines: number; maxBytes: number }
): string {
  const lines = body.split("\n");
  const kept: string[] = [];
  let bytes = 0;

  for (const line of lines.slice(0, budget.maxLines)) {
    const lineBytes = Buffer.byteLength(`${line}\n`, "utf-8");
    if (bytes + lineBytes > budget.maxBytes) {
      kept.push(TRUNCATION_NOTICE);
      return kept.join("\n");
    }
    kept.push(line);
    bytes += lineBytes;
  }

  if (lines.length > budget.maxLines) {
    kept.push(TRUNCATION_NOTICE);
  }

  return kept.join("\n");
}

/**
 * Store managing one or more host-side Memory Scope directories.
 */
export class ScopedMemoryStore {
  readonly #paths: Pick<
    DataPaths,
    "getOperatorMemoryDir" | "getBotMemoryDir" | "getProjectMemoryDir"
  >;
  readonly #queueFor: (key: string) => SerialQueue;

  constructor(input: {
    paths: Pick<
      DataPaths,
      "getOperatorMemoryDir" | "getBotMemoryDir" | "getProjectMemoryDir"
    >;
    queueFor?: (key: string) => SerialQueue;
  }) {
    this.#paths = input.paths;
    this.#queueFor = input.queueFor ?? serialQueueForKey;
  }

  /** Resolve the absolute directory path for one Memory Scope. */
  dirOf(ref: MemoryScopeRef): string {
    switch (ref.scope) {
      case "operator": {
        return resolve(this.#paths.getOperatorMemoryDir());
      }
      case "bot": {
        return resolve(this.#paths.getBotMemoryDir(ref.scopeId));
      }
      case "project": {
        return resolve(this.#paths.getProjectMemoryDir(ref.scopeId));
      }
      default: {
        throw new Error("Unsupported memory scope.");
      }
    }
  }

  #realRootOf(ref: MemoryScopeRef): string {
    const dir = this.dirOf(ref);
    return existsSync(dir) ? realpathSync(dir) : dir;
  }

  /** Resolve and validate one relative path inside a scope directory. */
  resolveFile(
    ref: MemoryScopeRef,
    relPath: string
  ): { absolute: string; path: string } {
    const path = assertMemoryPath(relPath);
    const realRoot = this.#realRootOf(ref);
    const absolute = resolve(realRoot, path);
    const inside = (candidate: string): boolean =>
      candidate === realRoot || candidate.startsWith(`${realRoot}${sep}`);

    if (!inside(absolute)) {
      throw new Error("A memory path must stay inside its Memory Scope.");
    }

    const ancestor = nearestExistingAncestor(absolute, realRoot);
    const realAncestor = existsSync(ancestor)
      ? realpathSync(ancestor)
      : ancestor;
    if (!inside(realAncestor)) {
      throw new Error(
        "A memory path cannot leave its Memory Scope through a symlink."
      );
    }

    if (existsSync(absolute)) {
      const real = realpathSync(absolute);
      if (!inside(real)) {
        throw new Error(
          "A memory path cannot leave its Memory Scope through a symlink."
        );
      }
    }

    return { absolute, path };
  }

  /** List every Markdown file in one scope (`PINNED.md`, `MEMORY.md`, notes). */
  list(ref: MemoryScopeRef): MemoryFileEntry[] {
    const realRoot = this.#realRootOf(ref);
    if (!existsSync(realRoot)) {
      return [];
    }

    const files: MemoryFileEntry[] = [];
    const walk = (directory: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) {
          continue;
        }
        const absolute = join(directory, entry.name);
        if (entry.isDirectory()) {
          walk(absolute);
          continue;
        }
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) {
          continue;
        }
        const stat = statSync(absolute);
        const relativePath = relative(realRoot, realpathSync(absolute));
        if (relativePath.startsWith("..") || isAbsolute(relativePath)) {
          continue;
        }
        const path = relativePath.split(sep).join("/");
        files.push({
          scope: ref.scope,
          path,
          kind: classifyMemoryFile(path),
          bytes: stat.size,
          updatedAt: stat.mtimeMs,
        });
      }
    };

    walk(realRoot);

    return files.toSorted((left, right) => {
      const rankDiff = kindRank(left.kind) - kindRank(right.kind);
      if (rankDiff !== 0) {
        return rankDiff;
      }
      return left.path.localeCompare(right.path);
    });
  }

  /** Read one bounded page of a file for model tool calls. */
  read(
    ref: MemoryScopeRef,
    input: { path: string; offset?: number; limit?: number }
  ): MemoryFileBody {
    const { absolute, path } = this.resolveFile(ref, input.path);
    if (!existsSync(absolute)) {
      throw new MemoryFileNotFoundError(path);
    }

    const body = readFileSync(absolute, "utf-8");
    const lines = body.split("\n");
    const offset = Math.max(1, input.offset ?? 1);
    const limit = Math.min(
      MEMORY_READ_MAX_LIMIT,
      Math.max(1, input.limit ?? MEMORY_READ_DEFAULT_LIMIT)
    );
    const start = Math.min(offset - 1, lines.length);
    const page: string[] = [];
    let used = 0;
    let cut = false;

    for (const line of lines.slice(start, start + limit)) {
      const size =
        Buffer.byteLength(line, "utf-8") + (page.length === 0 ? 0 : 1);
      if (used + size > MEMORY_READ_MAX_BYTES) {
        if (page.length === 0) {
          page.push(cutToBytes(line, MEMORY_READ_MAX_BYTES));
        }
        cut = true;
        break;
      }
      page.push(line);
      used += size;
    }

    return {
      scope: ref.scope,
      path,
      content: page.join("\n"),
      truncated: cut || start + page.length < lines.length,
      totalLines: lines.length,
      bytes: Buffer.byteLength(body, "utf-8"),
    };
  }

  /** Read one whole file without pagination for the settings editor. */
  readWhole(ref: MemoryScopeRef, relPath: string): MemoryFileBody {
    const { absolute, path } = this.resolveFile(ref, relPath);
    if (!existsSync(absolute)) {
      throw new MemoryFileNotFoundError(path);
    }

    const body = readFileSync(absolute, "utf-8");
    return {
      scope: ref.scope,
      path,
      content: body,
      truncated: false,
      totalLines: body.split("\n").length,
      bytes: Buffer.byteLength(body, "utf-8"),
    };
  }

  /**
   * Build the combined top-layer Memory Snapshot across the active scopes in
   * canonical order (`operator` -> `bot` -> `project`).
   */
  buildSnapshot(refs: readonly MemoryScopeRef[]): {
    text: string | null;
    breakdown: MemorySnapshotBreakdown;
  } {
    const sections: string[] = [];
    const breakdown: MemorySnapshotBreakdown = {
      operatorTokens: 0,
      botTokens: 0,
      projectTokens: 0,
    };
    let totalBytes = 0;

    for (const ref of refs) {
      const root = this.#realRootOf(ref);
      const pinnedPath = join(root, MEMORY_PINNED_FILE);
      const indexPath = join(root, MEMORY_INDEX_FILE);
      const budget = SCOPE_BUDGETS[ref.scope];

      const scopeParts: string[] = [];
      if (existsSync(pinnedPath)) {
        const pinnedBody = readFileSync(pinnedPath, "utf-8").trimEnd();
        if (pinnedBody.length > 0) {
          scopeParts.push(
            `<memory_pinned scope="${ref.scope}" path="${MEMORY_PINNED_FILE}">\n${pinnedBody}\n</memory_pinned>`
          );
        }
      }

      if (existsSync(indexPath)) {
        const indexBody = cutIndexBody(
          readFileSync(indexPath, "utf-8"),
          budget
        ).trimEnd();
        if (indexBody.length > 0) {
          scopeParts.push(
            `<memory_index scope="${ref.scope}" path="${MEMORY_INDEX_FILE}">\n${indexBody}\n</memory_index>`
          );
        }
      }

      if (scopeParts.length === 0) {
        continue;
      }

      let block = scopeParts.join("\n\n");
      const remaining = MEMORY_SNAPSHOT_MAX_BYTES - totalBytes;
      if (remaining <= 0) {
        break;
      }
      const blockBytes = Buffer.byteLength(block, "utf-8");
      if (blockBytes > remaining) {
        block = `${cutToBytes(block, Math.max(0, remaining - TRUNCATION_NOTICE.length - 1))}\n${TRUNCATION_NOTICE}`;
      }

      totalBytes += Buffer.byteLength(block, "utf-8");
      const tokens = estimateSnapshotTokens(block);
      if (ref.scope === "operator") {
        breakdown.operatorTokens += tokens;
      } else if (ref.scope === "bot") {
        breakdown.botTokens += tokens;
      } else {
        breakdown.projectTokens += tokens;
      }
      sections.push(block);
    }

    return {
      text: sections.length > 0 ? sections.join("\n\n") : null,
      breakdown,
    };
  }

  /** Create or replace one file atomically. */
  async write(
    ref: MemoryScopeRef,
    input: { path: string; content: string; caller: MemoryWriteCaller }
  ): Promise<MemoryWriteResult> {
    return await this.#queueFor(scopeKey(ref)).run(() => {
      const { path } = this.resolveFile(ref, input.path);
      this.#assertWritable(ref.scope, path, input.caller);
      return this.#writeDirect(ref, path, input.content, true);
    });
  }

  /** Replace one exact string occurrence in an existing file. */
  async edit(
    ref: MemoryScopeRef,
    input: {
      path: string;
      oldText: string;
      newText: string;
      caller: MemoryWriteCaller;
    }
  ): Promise<{ scope: MemoryScope; replacements: number; bytes: number }> {
    return await this.#queueFor(scopeKey(ref)).run(() => {
      const { absolute, path } = this.resolveFile(ref, input.path);
      this.#assertWritable(ref.scope, path, input.caller);
      if (!existsSync(absolute)) {
        throw new MemoryFileNotFoundError(path);
      }

      const body = readFileSync(absolute, "utf-8");
      const occurrences = body.split(input.oldText).length - 1;
      if (occurrences === 0) {
        throw new Error(`The old text does not appear in ${path}.`);
      }
      if (occurrences > 1) {
        throw new Error(
          `The old text appears ${occurrences} times in ${path}. Add more context so it appears once.`
        );
      }

      const next = body.replace(input.oldText, input.newText);
      const result = this.#writeDirect(ref, path, next, false);
      return { scope: ref.scope, replacements: 1, bytes: result.bytes };
    });
  }

  /** Remove one file in a scope. */
  async remove(
    ref: MemoryScopeRef,
    input: { path: string; caller: MemoryWriteCaller }
  ): Promise<{ scope: MemoryScope; removed: boolean }> {
    return await this.#queueFor(scopeKey(ref)).run(() => {
      const { absolute, path } = this.resolveFile(ref, input.path);
      this.#assertWritable(ref.scope, path, input.caller);
      if (!existsSync(absolute)) {
        return { scope: ref.scope, removed: false };
      }

      rmSync(absolute, { force: true });
      return { scope: ref.scope, removed: true };
    });
  }

  /** Move one file across scopes or paths without deadlock. */
  async moveFile(input: {
    from: MemoryScopeRef;
    fromPath: string;
    to: MemoryScopeRef;
    toPath?: string;
    caller: MemoryWriteCaller;
  }): Promise<MemoryMoveResult> {
    const fromKey = scopeKey(input.from);
    const toKey = scopeKey(input.to);
    const targetRelPath = input.toPath ?? input.fromPath;

    const execute = (): MemoryMoveResult => {
      const source = this.resolveFile(input.from, input.fromPath);
      const dest = this.resolveFile(input.to, targetRelPath);
      this.#assertWritable(input.from.scope, source.path, input.caller);
      this.#assertWritable(input.to.scope, dest.path, input.caller);

      if (!existsSync(source.absolute)) {
        throw new MemoryFileNotFoundError(source.path);
      }
      if (fromKey === toKey && source.path === dest.path) {
        return {
          fromScope: input.from.scope,
          fromScopeId: input.from.scopeId,
          fromPath: source.path,
          toScope: input.to.scope,
          toScopeId: input.to.scopeId,
          toPath: dest.path,
        };
      }

      const content = readFileSync(source.absolute, "utf-8");
      this.#writeDirect(input.to, dest.path, content, true);
      rmSync(source.absolute, { force: true });

      return {
        fromScope: input.from.scope,
        fromScopeId: input.from.scopeId,
        fromPath: source.path,
        toScope: input.to.scope,
        toScopeId: input.to.scopeId,
        toPath: dest.path,
      };
    };

    if (fromKey === toKey) {
      return await this.#queueFor(fromKey).run(execute);
    }

    // Acquire the two scope queues in canonical lexicographical order to avoid deadlock.
    const [firstKey, secondKey] =
      fromKey < toKey ? [fromKey, toKey] : [toKey, fromKey];
    return await this.#queueFor(firstKey).run(() =>
      this.#queueFor(secondKey).run(execute)
    );
  }

  /** Hash every file across a list of scopes to compute `changedFiles`. */
  snapshotHashes(refs: readonly MemoryScopeRef[]): Map<string, string> {
    const hashes = new Map<string, string>();
    for (const ref of refs) {
      for (const file of this.list(ref)) {
        const { absolute } = this.resolveFile(ref, file.path);
        const key = `${scopeKey(ref)}/${file.path}`;
        hashes.set(key, hashText(readFileSync(absolute, "utf-8")));
      }
    }
    return hashes;
  }

  /** Export one or more scopes into a single human-readable Markdown document. */
  exportMarkdown(refs: readonly MemoryScopeRef[]): string {
    const blocks: string[] = [];
    for (const ref of refs) {
      const files = this.list(ref);
      if (files.length === 0) {
        continue;
      }
      blocks.push(`# Scope: ${ref.scope} (${ref.scopeId})`);
      for (const file of files) {
        const body = this.readWhole(ref, file.path);
        blocks.push(`## ${file.path}\n\n${body.content.trimEnd()}`);
      }
    }
    return blocks.join("\n\n");
  }

  #assertWritable(
    scope: MemoryScope,
    path: string,
    caller: MemoryWriteCaller
  ): void {
    if (caller === "dream" && path === MEMORY_PINNED_FILE) {
      throw new PinnedMemoryProtectedError(scope, path);
    }
  }

  #writeDirect(
    ref: MemoryScopeRef,
    path: string,
    content: string,
    create: boolean
  ): MemoryWriteResult {
    const { absolute } = this.resolveFile(ref, path);
    const existed = existsSync(absolute);

    if (!existed && !create) {
      throw new MemoryFileNotFoundError(path);
    }

    const bytes = Buffer.byteLength(content, "utf-8");
    if (bytes > MEMORY_NOTE_MAX_BYTES) {
      throw new MemoryFileTooLargeError(path, bytes);
    }

    mkdirSync(dirname(absolute), { recursive: true });
    const temporary = join(dirname(absolute), `.${randomUUID()}.memory.tmp`);
    writeFileSync(temporary, content, "utf-8");
    renameSync(temporary, absolute);

    return {
      scope: ref.scope,
      path,
      created: !existed,
      bytes,
      lines: content.split("\n").length,
    };
  }
}

/** Return sorted scoped paths that differed between two hash snapshots. */
export function diffScopedHashes(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>
): string[] {
  const changed = new Set<string>();
  for (const [path, hash] of after) {
    if (before.get(path) !== hash) {
      changed.add(path);
    }
  }
  for (const path of before.keys()) {
    if (!after.has(path)) {
      changed.add(path);
    }
  }
  return [...changed].toSorted();
}
