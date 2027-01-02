/**
 * Workspace file read model: list entries, stat, locate, paged UTF-8 text, and full bytes.
 *
 * Every filesystem operation executes strictly through `workspace.sandbox` so
 * Local Computer and Remote Computers share the exact same boundary.
 */
import type { DirEntry, Sandbox } from "@workspace/sandbox";

import { ApiError } from "../../errors";
import {
  basenameOf,
  directoryKindOf,
  resolveRegularFile,
  resolveTarget,
  versionOf,
  workspacePathOf,
} from "./workspace.paths";
import type { WorkspaceRoots } from "./workspace.paths";

// ── Limits ──────────────────────────────────────────────────────────────────
export interface WorkspaceLimits {
  /** Maximum bytes for a text page or bounded preview window. */
  readonly maxBytes: number;
  /** Maximum bytes for reading a complete file. */
  readonly maxFileBytes: number;
  /** Maximum lines in a single text page. */
  readonly maxLines: number;
  /** Maximum direct children returned in one directory listing. */
  readonly maxEntries: number;
}

export const DEFAULT_LIMITS: WorkspaceLimits = {
  maxBytes: 2 * 1024 * 1024,
  maxFileBytes: 32 * 1024 * 1024,
  maxLines: 5000,
  maxEntries: 2000,
};

/** Optional limits and request cancellation signal for a workspace read. */
export interface WorkspaceReadOptions {
  readonly limits?: WorkspaceLimits;
  readonly signal?: AbortSignal;
}

// ── Directory Listing ───────────────────────────────────────────────────────

/** Direct child entry of a directory. */
export interface WorkspaceEntry {
  readonly name: string;
  readonly type: "file" | "directory" | "other";
}

export interface WorkspaceListing {
  /** Workspace-relative directory path (empty string for primary root). */
  readonly path: string;
  /** Display name of the primary workspace root. */
  readonly rootName: string;
  readonly entries: readonly WorkspaceEntry[];
  /** True when additional entries were omitted beyond `maxEntries`. */
  readonly truncated: boolean;
}

const ORDER = { directory: 0, file: 1, other: 2 } as const;

function compareEntries(a: WorkspaceEntry, b: WorkspaceEntry): number {
  return (
    ORDER[a.type] - ORDER[b.type] ||
    a.name.localeCompare(b.name, undefined, {
      numeric: true,
      sensitivity: "base",
    })
  );
}

function entryOf(dirent: DirEntry): WorkspaceEntry {
  if (dirent.isDirectory) {
    return { name: dirent.name, type: "directory" };
  }
  if (dirent.isFile) {
    return { name: dirent.name, type: "file" };
  }
  return { name: dirent.name, type: "other" };
}

/** List direct children of a directory inside the session workspace. */
export async function listEntries(
  workspace: WorkspaceRoots,
  inputPath: string,
  options: Pick<WorkspaceReadOptions, "limits"> = {}
): Promise<WorkspaceListing> {
  const limits = options.limits ?? DEFAULT_LIMITS;
  const target = await resolveTarget(workspace, inputPath);
  if (!target.info.isDirectory) {
    throw new ApiError("WORKSPACE_NOT_DIRECTORY", {
      data: { path: inputPath, kind: directoryKindOf(target) },
    });
  }

  const dirents = await workspace.sandbox.readdir(target.realPath);
  const entries = dirents.map(entryOf).toSorted(compareEntries);

  return {
    path: await workspacePathOf(workspace, target.realPath),
    rootName: basenameOf(workspace.primaryDir),
    entries: entries.slice(0, limits.maxEntries),
    truncated: entries.length > limits.maxEntries,
  };
}

// ── Metadata & Locate ───────────────────────────────────────────────────────

export interface WorkspaceFileStat {
  /** Canonical path after symlink resolution. */
  readonly absolutePath: string;
  /** Opaque file version stamp for comparison. */
  readonly version: string;
  /** File size in bytes. */
  readonly bytes: number;
}

export interface WorkspaceLocatedPath {
  /** Canonical path inside the workspace after symlink resolution. */
  readonly absolutePath: string;
  /** Whether the resolved path is a file or directory. */
  readonly kind: "file" | "directory";
}

/** Resolve any workspace file or directory path to its canonical path and kind. */
export async function locateWorkspacePath(
  workspace: WorkspaceRoots,
  inputPath: string
): Promise<WorkspaceLocatedPath> {
  const target = await resolveTarget(workspace, inputPath);
  if (target.info.isDirectory) {
    return {
      absolutePath: target.realPath,
      kind: "directory",
    };
  }
  if (target.info.isFile) {
    return {
      absolutePath: target.realPath,
      kind: "file",
    };
  }
  throw new ApiError("WORKSPACE_NOT_REGULAR_FILE", {
    data: { path: inputPath, kind: "other" },
  });
}

/** Read metadata of a regular workspace file. */
export async function statWorkspaceFile(
  workspace: WorkspaceRoots,
  inputPath: string
): Promise<WorkspaceFileStat> {
  const target = await resolveRegularFile(workspace, inputPath);
  return {
    absolutePath: target.realPath,
    version: versionOf(target.fileInfo),
    bytes: target.fileInfo.size ?? 0,
  };
}

// ── Paged UTF-8 Text ────────────────────────────────────────────────────────

export interface WorkspaceTextRange {
  readonly offset?: number;
  readonly limit?: number;
}

export interface WorkspaceTextPage {
  readonly absolutePath: string;
  readonly version: string;
  /** Total byte size of the file. */
  readonly bytes: number;
  /** 1-based line number of the first line on this page. */
  readonly offset: number;
  /** Page lines joined by `\n` without a trailing newline. */
  readonly text: string;
  /** Number of lines in this page; `0` when offset is past EOF. */
  readonly lines: number;
  /** True when this page includes the final line of the file. */
  readonly eof: boolean;
}

export type WorkspaceTextRefusal =
  | "not-text"
  | "not-regular-file"
  | "too-large";

export type WorkspaceTextResult =
  | ({ readonly kind: "text" } & WorkspaceTextPage)
  | {
      readonly kind: "refused";
      readonly path: string;
      readonly reason: WorkspaceTextRefusal;
    };

const NUL = String.fromCodePoint(0);

interface Page {
  readonly text: string;
  readonly lines: number;
  readonly eof: boolean;
}

async function* byteChunksOf(
  sandbox: Sandbox,
  path: string,
  signal?: AbortSignal
): AsyncGenerator<Uint8Array> {
  if (sandbox.readByteStream !== undefined) {
    yield* sandbox.readByteStream(
      path,
      signal === undefined ? undefined : { signal }
    );
    return;
  }
  if (signal?.aborted === true) {
    throw new DOMException("The operation was aborted", "AbortError");
  }
  yield await sandbox.readFileBuffer(path);
}

async function cutPage(
  chunks: AsyncIterable<string>,
  offset: number,
  limit: number,
  maxBytes: number,
  path: string
): Promise<Page> {
  const last = offset + limit - 1;
  const lines: string[] = [];
  let current = "";
  let bytes = 0;
  let lineNumber = 1;

  const admit = (size: number): void => {
    bytes += size;
    if (bytes > maxBytes) {
      throw new ApiError("WORKSPACE_TOO_LARGE", {
        data: { path, limit: maxBytes },
      });
    }
  };
  const complete = (): void => {
    if (lines.length > 0) {
      admit(1);
    }
    lines.push(current);
    current = "";
  };

  for await (const chunk of chunks) {
    let position = 0;
    while (position < chunk.length) {
      if (lineNumber > last) {
        return { text: lines.join("\n"), lines: lines.length, eof: false };
      }
      const newline = chunk.indexOf("\n", position);
      const segment =
        newline === -1 ? chunk.slice(position) : chunk.slice(position, newline);
      if (lineNumber >= offset) {
        admit(Buffer.byteLength(segment, "utf-8"));
        current += segment;
      }
      if (newline === -1) {
        break;
      }
      if (lineNumber >= offset) {
        complete();
      }
      lineNumber += 1;
      position = newline + 1;
    }
  }

  if (current.length > 0) {
    complete();
  }
  return { text: lines.join("\n"), lines: lines.length, eof: true };
}

async function* decodeUtf8(
  sandbox: Sandbox,
  path: string,
  signal?: AbortSignal
): AsyncGenerator<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for await (const chunk of byteChunksOf(sandbox, path, signal)) {
      yield decoder.decode(chunk, { stream: true });
    }
    yield decoder.decode();
  } catch (error: unknown) {
    if (error instanceof TypeError) {
      throw new ApiError("WORKSPACE_NOT_TEXT", { data: { path } });
    }
    throw error;
  }
}

function refusalOf(error: unknown): WorkspaceTextRefusal | undefined {
  if (!(error instanceof ApiError)) {
    return;
  }
  switch (error.code) {
    case "WORKSPACE_NOT_REGULAR_FILE": {
      return "not-regular-file";
    }
    case "WORKSPACE_NOT_TEXT": {
      return "not-text";
    }
    case "WORKSPACE_TOO_LARGE": {
      return "too-large";
    }
    default: {
      break;
    }
  }
}

/** Read one line-paged UTF-8 text window from a workspace file via Sandbox. */
export async function readTextPage(
  workspace: WorkspaceRoots,
  inputPath: string,
  range: WorkspaceTextRange,
  options: WorkspaceReadOptions = {}
): Promise<WorkspaceTextResult> {
  const limits = options.limits ?? DEFAULT_LIMITS;
  const offset = range.offset ?? 1;
  const limit = range.limit ?? limits.maxLines;

  if (!Number.isSafeInteger(offset) || offset < 1) {
    throw new ApiError("BAD_REQUEST", {
      message: "offset must be a positive integer",
    });
  }
  if (limit < 1 || limit > limits.maxLines) {
    throw new ApiError("BAD_REQUEST", {
      message: `limit must be between 1 and ${limits.maxLines}`,
    });
  }

  try {
    const target = await resolveRegularFile(workspace, inputPath);
    const page = await cutPage(
      decodeUtf8(workspace.sandbox, target.realPath, options.signal),
      offset,
      limit,
      limits.maxBytes,
      inputPath
    );
    if (page.text.includes(NUL)) {
      throw new ApiError("WORKSPACE_NOT_TEXT", { data: { path: inputPath } });
    }

    return {
      kind: "text",
      absolutePath: target.realPath,
      version: versionOf(target.fileInfo),
      bytes: target.fileInfo.size ?? 0,
      offset,
      text: page.text,
      lines: page.lines,
      eof: page.eof,
    };
  } catch (error: unknown) {
    const reason = refusalOf(error);
    if (reason === undefined) {
      throw error;
    }
    return { kind: "refused", path: inputPath, reason };
  }
}

// ── Complete Bytes ──────────────────────────────────────────────────────────

export interface WorkspaceFileBytes {
  /** Canonical path after symlink resolution. */
  readonly absolutePath: string;
  /** Opaque version stamp. */
  readonly version: string;
  /** Byte length of `data`. */
  readonly bytes: number;
  /** Raw file bytes ready for HTTP `Response`. */
  readonly data: Uint8Array<ArrayBuffer>;
}

async function readBounded(
  sandbox: Sandbox,
  path: string,
  maxBytes: number,
  inputPath: string,
  signal?: AbortSignal
): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = [];
  let total = 0;

  for await (const chunk of byteChunksOf(sandbox, path, signal)) {
    total += chunk.byteLength;
    if (total > maxBytes) {
      throw new ApiError("WORKSPACE_TOO_LARGE", {
        data: { path: inputPath, limit: maxBytes },
      });
    }
    chunks.push(chunk);
  }

  return new Uint8Array(Buffer.concat(chunks));
}

/** Read complete bytes of a regular workspace file via Sandbox. */
export async function readFileBytes(
  workspace: WorkspaceRoots,
  inputPath: string,
  options: WorkspaceReadOptions = {}
): Promise<WorkspaceFileBytes> {
  const limits = options.limits ?? DEFAULT_LIMITS;
  const target = await resolveRegularFile(workspace, inputPath);

  if (
    target.fileInfo.size !== undefined &&
    target.fileInfo.size > limits.maxFileBytes
  ) {
    throw new ApiError("WORKSPACE_TOO_LARGE", {
      data: { path: inputPath, limit: limits.maxFileBytes },
    });
  }

  const data = await readBounded(
    workspace.sandbox,
    target.realPath,
    limits.maxFileBytes,
    inputPath,
    options.signal
  );
  return {
    absolutePath: target.realPath,
    version: versionOf(target.fileInfo),
    bytes: data.byteLength,
    data,
  };
}
