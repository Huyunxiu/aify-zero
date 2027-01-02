/**
 * Workspace path containment gate backed solely by the session's Sandbox seam.
 *
 * Normalizes paths using the workspace's own OS syntax (POSIX or Windows),
 * resolves symlink targets via `sandbox.realpath` + `sandbox.stat`, and
 * enforces containment against the canonical workspace roots without ever
 * calling host `node:fs` directly.
 */
import { posix, win32 } from "node:path";

import { SandboxPathDeniedError } from "@workspace/sandbox";
import type { FileStat, Sandbox } from "@workspace/sandbox";

import { ApiError } from "../../errors";

const WINDOWS_ABSOLUTE_PATH = /^([A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/u;

function isWindowsPath(value: string): boolean {
  return WINDOWS_ABSOLUTE_PATH.test(value);
}

function pathApiFor(root: string) {
  return isWindowsPath(root) ? win32 : posix;
}

/** Return the trailing directory/file name of a POSIX or Windows path. */
export function basenameOf(value: string): string {
  const api = pathApiFor(value);
  return api.basename(value) || value;
}

/** Allowed roots for one workspace request paired with the session's Sandbox. */
export interface WorkspaceRoots {
  /** Base directory for relative paths. */
  readonly primaryDir: string;
  /** Permitted roots; `primaryDir` is always included. */
  readonly roots: readonly string[];
  /** Execution seam owning the filesystem for this workspace. */
  readonly sandbox: Sandbox;
}

/** Resolved workspace path after symlink expansion and root containment check. */
export interface ResolvedTarget {
  /** Normalized requested path before symlink expansion. */
  readonly absolute: string;
  /** Canonical path after symlink resolution. */
  readonly realPath: string;
  /** Target metadata from `sandbox.stat`. */
  readonly info: FileStat;
  /** Whether the requested path itself is a symbolic link. */
  readonly isSymlink: boolean;
}

function isErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

/** Normalize a workspace input path using the workspace's native path syntax. */
export function normalizeInputPath(
  workspace: Pick<WorkspaceRoots, "primaryDir">,
  inputPath: string
): string {
  const api = pathApiFor(workspace.primaryDir);
  return api.isAbsolute(inputPath)
    ? api.resolve(inputPath)
    : api.resolve(workspace.primaryDir, inputPath);
}

async function realRootOf(sandbox: Sandbox, root: string): Promise<string> {
  const api = pathApiFor(root);
  if (sandbox.realpath === undefined) {
    return api.resolve(root);
  }
  return await sandbox.realpath(root).catch(() => api.resolve(root));
}

function contains(realRoot: string, target: string): boolean {
  const api = pathApiFor(realRoot);
  if (api === win32) {
    const normalizedRoot = realRoot.toLowerCase();
    const normalizedTarget = target.toLowerCase();
    const rel = win32.relative(normalizedRoot, normalizedTarget);
    return rel === "" || (!rel.startsWith("..") && !win32.isAbsolute(rel));
  }
  const rel = posix.relative(realRoot, target);
  return rel === "" || (!rel.startsWith("..") && !posix.isAbsolute(rel));
}

/**
 * Resolve a requested workspace path through `workspace.sandbox` and enforce
 * root containment after symlink resolution.
 */
export async function resolveTarget(
  workspace: WorkspaceRoots,
  inputPath: string
): Promise<ResolvedTarget> {
  const absolute = normalizeInputPath(workspace, inputPath);
  const { sandbox } = workspace;

  let info: FileStat;
  try {
    info = await sandbox.stat(absolute);
  } catch (error: unknown) {
    if (error instanceof SandboxPathDeniedError) {
      throw new ApiError("WORKSPACE_OUTSIDE", { data: { path: inputPath } });
    }
    if (isErrorCode(error, "ENOENT")) {
      throw new ApiError("WORKSPACE_NOT_FOUND", { data: { path: inputPath } });
    }
    throw error;
  }

  let realPath: string;
  if (sandbox.realpath === undefined) {
    realPath = absolute;
  } else {
    try {
      realPath = await sandbox.realpath(absolute);
    } catch (error: unknown) {
      if (error instanceof SandboxPathDeniedError) {
        throw new ApiError("WORKSPACE_OUTSIDE", { data: { path: inputPath } });
      }
      if (isErrorCode(error, "ENOENT")) {
        throw new ApiError("WORKSPACE_NOT_FOUND", {
          data: { path: inputPath },
        });
      }
      throw error;
    }
  }

  const realRoots = await Promise.all(
    workspace.roots.map((root) => realRootOf(sandbox, root))
  );
  if (!realRoots.some((root) => contains(root, realPath))) {
    throw new ApiError("WORKSPACE_OUTSIDE", { data: { path: inputPath } });
  }

  return {
    absolute,
    realPath,
    info,
    isSymlink: info.isSymbolicLink === true,
  };
}

/** Resolved regular file with target metadata. */
export interface ResolvedFile extends ResolvedTarget {
  /** Metadata of the regular file target. */
  readonly fileInfo: FileStat;
}

/**
 * Resolve a regular file (or a symlink inside the workspace pointing to a
 * regular file inside the workspace).
 */
export async function resolveRegularFile(
  workspace: WorkspaceRoots,
  inputPath: string
): Promise<ResolvedFile> {
  const target = await resolveTarget(workspace, inputPath);
  const fileInfo = target.info;
  if (!fileInfo.isFile) {
    throw new ApiError("WORKSPACE_NOT_REGULAR_FILE", {
      data: { path: inputPath, kind: fileKindOf(fileInfo) },
    });
  }
  return { ...target, fileInfo };
}

/** Payload for `WORKSPACE_NOT_REGULAR_FILE`. */
export function fileKindOf(info: FileStat): "directory" | "other" {
  return info.isDirectory ? "directory" : "other";
}

/** Payload for `WORKSPACE_NOT_DIRECTORY`. */
export function directoryKindOf(
  target: ResolvedTarget
): "file" | "symlink" | "other" {
  if (target.isSymlink) {
    return "symlink";
  }
  return target.info.isFile ? "file" : "other";
}

/** Opaque version stamp derived from target mtime and byte size. */
export function versionOf(info: FileStat): string {
  const mtimeMs = info.mtime === undefined ? 0 : info.mtime.getTime();
  return `${Math.floor(mtimeMs)}:${info.size ?? 0}`;
}

/** Path relative to `primaryDir` with forward slashes; empty string at root. */
export async function workspacePathOf(
  workspace: WorkspaceRoots,
  realPath: string
): Promise<string> {
  const root = await realRootOf(workspace.sandbox, workspace.primaryDir);
  const api = pathApiFor(root);
  return api.relative(root, realPath).split(api.sep).join("/");
}
