/**
 * The Markdown files of one Bot's Memory Directory.
 *
 * The store is the only writer of these files. Every path is relative, ends in
 * `.md`, and resolves inside the Bot's Memory Directory after symlinks are
 * followed, so a malformed tool call cannot read or write another file. A write
 * lands through a temporary file in the same directory, so a reader sees the old
 * body or the new one and never half of each. Mutating calls are serialized per
 * Bot, so two sessions of the same Bot cannot interleave their edits.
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
  MEMORY_INDEX_FILE,
  MEMORY_INDEX_MAX_BYTES,
  MEMORY_INDEX_MAX_LINES,
  MEMORY_NOTE_MAX_BYTES,
  MEMORY_READ_DEFAULT_LIMIT,
  MEMORY_READ_MAX_LIMIT,
  MEMORY_READ_MAX_BYTES,
} from "@workspace/agent-client";
import type {
  MemoryFileBody,
  MemoryFileEntry,
  MemoryWriteResult,
} from "@workspace/agent-client";

import { serialQueueOf } from "./serial-queue";
import type { SerialQueue } from "./serial-queue";

/** The requested memory file does not exist. */
export class MemoryFileNotFoundError extends Error {
  constructor(path: string) {
    super(`Memory file not found: ${path}`);
    this.name = "MemoryFileNotFoundError";
  }
}

/** The requested write is larger than one Memory Note may be. */
export class MemoryFileTooLargeError extends Error {
  constructor(path: string, bytes: number) {
    super(
      `The memory file ${path} would be ${bytes} bytes; the limit is ${MEMORY_NOTE_MAX_BYTES}.`
    );
    this.name = "MemoryFileTooLargeError";
  }
}

/** The notice that follows a truncated `MEMORY.md` snapshot. */
const TRUNCATION_NOTICE =
  "[The Memory Index reached its size budget. Move details into Memory Notes and keep MEMORY.md a short map.]";

/** Throw when a relative path is not a memory note path. */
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
    throw new Error("A memory path is relative to the Memory Directory.");
  }

  const normalized = relPath.replace(/\/+/gu, "/").replace(/^\.\//u, "");

  if (!normalized.toLowerCase().endsWith(".md")) {
    throw new Error("A memory file name ends in .md.");
  }
  if (
    normalized.split("/").some((segment) => segment === ".." || segment === ".")
  ) {
    throw new Error("A memory path stays inside the Memory Directory.");
  }

  return normalized;
}

/** The real path of the nearest existing ancestor of `target`, or the root. */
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

/**
 * One Bot's Memory Directory.
 *
 * Every write goes through the Bot's queue, so two writes of one Bot cannot
 * interleave. The Bot's queue is the queue a test may replace.
 */
export class MemoryStore {
  readonly #root: string;
  readonly #queue: SerialQueue;

  constructor(input: { botId: string; dir: string; queue?: SerialQueue }) {
    this.#queue = input.queue ?? serialQueueOf(input.botId);
    this.#root = resolve(input.dir);
  }

  /** The absolute directory this store owns. */
  get dir(): string {
    return this.#root;
  }

  /**
   * The real path of the Memory Directory now.
   *
   * The directory may not exist when the store is built: the first write
   * creates it. Resolve it on every use, so a temporary root behind a link
   * (`/var` on macOS) or a short name or junction (Windows) gives the same
   * path as the files it holds.
   */
  #realRoot(): string {
    return existsSync(this.#root) ? realpathSync(this.#root) : this.#root;
  }

  /**
   * Resolve one relative path to the absolute file inside the directory.
   *
   * It rejects traversal, a non-Markdown name, and a symlink that leaves the
   * directory. It does not create anything.
   */
  resolveFile(relPath: string): { absolute: string; path: string } {
    const path = assertMemoryPath(relPath);
    const realRoot = this.#realRoot();
    const absolute = resolve(realRoot, path);
    const inside = (candidate: string): boolean =>
      candidate === realRoot || candidate.startsWith(`${realRoot}${sep}`);

    if (!inside(absolute)) {
      throw new Error("A memory path stays inside the Memory Directory.");
    }

    const ancestor = nearestExistingAncestor(absolute, realRoot);
    const realAncestor = existsSync(ancestor)
      ? realpathSync(ancestor)
      : ancestor;
    if (!inside(realAncestor)) {
      throw new Error(
        "A memory path leaves the Memory Directory through a link."
      );
    }

    if (existsSync(absolute)) {
      const real = realpathSync(absolute);
      if (!inside(real)) {
        throw new Error(
          "A memory path leaves the Memory Directory through a link."
        );
      }
    }

    return { absolute, path };
  }

  /** List every memory file, with the index first. */
  list(): MemoryFileEntry[] {
    const realRoot = this.#realRoot();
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
          path,
          kind: path === MEMORY_INDEX_FILE ? "index" : "note",
          bytes: stat.size,
          updatedAt: stat.mtimeMs,
        });
      }
    };

    walk(realRoot);

    return files.toSorted((left, right) => {
      if (left.kind !== right.kind) {
        return left.kind === "index" ? -1 : 1;
      }
      return left.path.localeCompare(right.path);
    });
  }

  /** Read one file from a 1-based line offset, for at most `limit` lines. */
  read(input: {
    path: string;
    offset?: number;
    limit?: number;
  }): MemoryFileBody {
    const { absolute, path } = this.resolveFile(input.path);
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
    // A line count alone does not bound a tool result: one line can hold the
    // whole note. Stop at the byte budget and cut the line that crosses it.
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
      path,
      content: page.join("\n"),
      truncated: cut || start + page.length < lines.length,
      totalLines: lines.length,
      bytes: Buffer.byteLength(body, "utf-8"),
    };
  }

  /**
   * Read one whole file.
   *
   * The settings page edits the file, so a page cut would rewrite the tail with
   * the head on save. The model still reads through {@link read}, which keeps
   * its own page small.
   */
  readWhole(path: string): MemoryFileBody {
    const { absolute, path: relativePath } = this.resolveFile(path);
    if (!existsSync(absolute)) {
      throw new MemoryFileNotFoundError(relativePath);
    }

    const body = readFileSync(absolute, "utf-8");

    return {
      path: relativePath,
      content: body,
      truncated: false,
      totalLines: body.split("\n").length,
      bytes: Buffer.byteLength(body, "utf-8"),
    };
  }

  /**
   * The `MEMORY.md` snapshot for one Run, cut to the size budget.
   *
   * The cut keeps whole lines. A file over either budget ends with one line
   * that tells the reader how to reduce it.
   */
  snapshotIndex(): string | null {
    const absolute = join(this.#realRoot(), MEMORY_INDEX_FILE);
    if (!existsSync(absolute)) {
      return null;
    }

    const body = readFileSync(absolute, "utf-8");
    const lines = body.split("\n");
    const kept: string[] = [];
    let bytes = 0;

    for (const line of lines.slice(0, MEMORY_INDEX_MAX_LINES)) {
      const lineBytes = Buffer.byteLength(`${line}\n`, "utf-8");
      if (bytes + lineBytes > MEMORY_INDEX_MAX_BYTES) {
        kept.push(TRUNCATION_NOTICE);
        return kept.join("\n");
      }
      kept.push(line);
      bytes += lineBytes;
    }

    if (lines.length > MEMORY_INDEX_MAX_LINES) {
      kept.push(TRUNCATION_NOTICE);
    }

    return kept.join("\n");
  }

  /** Create or replace one file, atomically. */
  async write(input: {
    path: string;
    content: string;
  }): Promise<MemoryWriteResult> {
    return await this.#queue.run(() =>
      this.#write(input.path, input.content, true)
    );
  }

  /** Replace one exact string in one file. */
  async edit(input: {
    path: string;
    oldText: string;
    newText: string;
  }): Promise<{ replacements: number; bytes: number }> {
    return await this.#queue.run(() => {
      const { absolute, path } = this.resolveFile(input.path);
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
      const result = this.#write(path, next, false);

      return { replacements: 1, bytes: result.bytes };
    });
  }

  /** Remove one file. */
  async remove(input: { path: string }): Promise<{ removed: boolean }> {
    return await this.#queue.run(() => {
      const { absolute } = this.resolveFile(input.path);
      if (!existsSync(absolute)) {
        return { removed: false };
      }

      rmSync(absolute, { force: true });

      return { removed: true };
    });
  }

  /**
   * A content hash of every memory file, keyed by relative path.
   *
   * A consolidation pass takes one snapshot before it runs and one after, and
   * the difference is the list of changed files.
   */
  snapshotHashes(): Map<string, string> {
    const hashes = new Map<string, string>();

    for (const file of this.list()) {
      const { absolute } = this.resolveFile(file.path);
      hashes.set(file.path, hashText(readFileSync(absolute, "utf-8")));
    }

    return hashes;
  }

  /** The write of one file; the caller either holds the queue or is the queue. */
  #write(path: string, content: string, create: boolean): MemoryWriteResult {
    const { absolute } = this.resolveFile(path);
    const existed = existsSync(absolute);

    if (!existed && !create) {
      throw new MemoryFileNotFoundError(path);
    }

    // One write is one read for every later caller: a note that a model pastes a
    // log into must not become a file the server reads whole on every turn.
    const bytes = Buffer.byteLength(content, "utf-8");
    if (bytes > MEMORY_NOTE_MAX_BYTES) {
      throw new MemoryFileTooLargeError(path, bytes);
    }

    mkdirSync(dirname(absolute), { recursive: true });

    const directory = dirname(absolute);
    const temporary = join(directory, `.${randomUUID()}.memory.tmp`);
    writeFileSync(temporary, content, "utf-8");
    renameSync(temporary, absolute);

    return {
      path,
      created: !existed,
      bytes,
      lines: content.split("\n").length,
    };
  }
}

/** Cut one text to a byte budget without splitting a character. */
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

/** A short, stable hash of one text; it only compares two snapshots. */
function hashText(text: string): string {
  let hash = 2_166_136_261;

  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.codePointAt(index) ?? 0;
    hash = Math.imul(hash, 16_777_619);
  }

  return Math.abs(hash).toString(16);
}

/** One store per Bot, so every caller shares the Bot's write queue. */
const stores = new Map<string, MemoryStore>();

/** Get the store of one Bot's Memory Directory. */
export function getMemoryStore(input: {
  botId: string;
  dir: string;
}): MemoryStore {
  const held = stores.get(input.botId);
  if (held !== undefined && held.dir === resolve(input.dir)) {
    return held;
  }

  const created = new MemoryStore(input);
  stores.set(input.botId, created);

  return created;
}
