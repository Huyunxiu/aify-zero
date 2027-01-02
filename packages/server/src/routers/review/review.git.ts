/**
 * Review diff git layer backed solely by `Sandbox.execFile`.
 *
 * Answers which workspace paths changed relative to `HEAD` and reads baseline
 * file bytes without spawning local host processes directly.
 */
import type { Sandbox } from "@workspace/sandbox";

import { ApiError } from "../../errors";

/** Upper bound on raw git stdout before aborting collection. */
const MAX_GIT_OUTPUT = 64 * 1024 * 1024;

/** Separator between NUL-delimited porcelain v2 records. */
const NUL = String.fromCodePoint(0);

/** Change status relative to baseline; aligns with `@pierre/trees`. */
export type ReviewChangeStatus =
  | "added"
  | "deleted"
  | "modified"
  | "renamed"
  | "untracked";

export interface ReviewChange {
  /** Path relative to the workspace primary directory. */
  readonly path: string;
  /** Previous path for renames, relative to the primary directory. */
  readonly oldPath?: string;
  readonly status: ReviewChangeStatus;
}

export interface RepositoryLocation {
  /** Repository root; all git commands execute here. */
  readonly root: string;
  /** Primary directory prefix inside the repository (empty or trailing `/`). */
  readonly prefix: string;
  /** True when the repository has at least one commit (`HEAD` exists). */
  readonly hasHead: boolean;
}

/** Result of probing a directory for a Git repository. */
export type RepositoryProbe =
  | { readonly kind: "repository"; readonly location: RepositoryLocation }
  | {
      readonly kind: "missing";
      readonly reason: "git-missing" | "not-a-repository";
    };

type GitRun =
  | { readonly kind: "ok"; readonly stdout: Buffer }
  | { readonly kind: "failed"; readonly error: unknown }
  | { readonly kind: "missing"; readonly error: unknown };

function isSpawnFailure(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return false;
  }
  const { code } = error as { code?: unknown };
  return code === "ENOENT" || code === "EACCES";
}

/** Execute one `git` command through the session's Sandbox seam. */
async function runGit(
  sandbox: Sandbox,
  cwd: string,
  args: readonly string[]
): Promise<GitRun> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let overflowed = false;
  const controller = new AbortController();

  try {
    const result = await sandbox.execFile("git", args, {
      cwd,
      signal: controller.signal,
      onData: (channel, chunk) => {
        if (channel !== "stdout") {
          return;
        }
        totalBytes += chunk.byteLength;
        if (totalBytes > MAX_GIT_OUTPUT) {
          overflowed = true;
          controller.abort();
          return;
        }
        chunks.push(Buffer.from(chunk));
      },
    });
    if (overflowed) {
      return {
        kind: "failed",
        error: new Error("git output exceeded maximum buffer size"),
      };
    }
    if (result.exitCode === 0 && !result.aborted && !result.timedOut) {
      return { kind: "ok", stdout: Buffer.concat(chunks) };
    }
    if (result.exitCode === 127) {
      return {
        kind: "missing",
        error: new Error("git executable not found (exit code 127)"),
      };
    }
    return {
      kind: "failed",
      error: new Error(
        `git exited with code ${String(result.exitCode ?? "null")}`
      ),
    };
  } catch (error: unknown) {
    return isSpawnFailure(error)
      ? { kind: "missing", error }
      : { kind: "failed", error };
  }
}

function textOf(bytes: Buffer): string {
  return bytes.toString("utf-8");
}

function prefixOf(prefix: string): string {
  if (prefix === "" || prefix.endsWith("/")) {
    return prefix;
  }
  return `${prefix}/`;
}

/** Locate the Git repository enclosing `dir` via the Sandbox seam. */
export async function locateRepository(
  sandbox: Sandbox,
  dir: string
): Promise<RepositoryProbe> {
  const top = await runGit(sandbox, dir, ["rev-parse", "--show-toplevel"]);

  if (top.kind !== "ok") {
    return {
      kind: "missing",
      reason: top.kind === "missing" ? "git-missing" : "not-a-repository",
    };
  }

  const root = textOf(top.stdout).trim();
  const prefixRun = await runGit(sandbox, dir, ["rev-parse", "--show-prefix"]);
  const prefix =
    prefixRun.kind === "ok" ? prefixOf(textOf(prefixRun.stdout).trim()) : "";

  const head = await runGit(sandbox, root, [
    "rev-parse",
    "--verify",
    "--quiet",
    "HEAD",
  ]);

  return {
    kind: "repository",
    location: { root, prefix, hasHead: head.kind === "ok" },
  };
}

function splitFixed(
  record: string,
  count: number
): { readonly fields: readonly string[]; readonly path: string } | null {
  const fields: string[] = [];
  let rest = record;

  for (let index = 0; index < count; index += 1) {
    const space = rest.indexOf(" ");

    if (space === -1) {
      return null;
    }

    fields.push(rest.slice(0, space));
    rest = rest.slice(space + 1);
  }

  return { fields, path: rest };
}

function statusOfXY(xy: string): ReviewChangeStatus {
  const staged = xy.slice(0, 1);
  const worktree = xy.slice(1, 2);

  if (staged === "D" || worktree === "D") {
    return "deleted";
  }
  if (staged === "A") {
    return "added";
  }
  return "modified";
}

/** Parse `git status --porcelain=v2 -z` output into repository-relative changes. */
export function parseStatus(output: string): readonly ReviewChange[] {
  const records = output.split(NUL);
  const changes: ReviewChange[] = [];

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];

    if (record === undefined || record === "") {
      continue;
    }

    const kind = record.slice(0, 1);

    if (kind === "?") {
      changes.push({ path: record.slice(2), status: "untracked" });
      continue;
    }

    if (kind === "!") {
      continue;
    }

    if (kind === "1") {
      const split = splitFixed(record.slice(2), 7);

      if (split !== null && split.path !== "") {
        changes.push({
          path: split.path,
          status: statusOfXY(split.fields[0] ?? ""),
        });
      }
      continue;
    }

    if (kind === "2") {
      const split = splitFixed(record.slice(2), 8);
      const oldPath = records[index + 1] ?? "";

      index += 1;

      if (split === null || split.path === "") {
        continue;
      }

      const copied = (split.fields[7] ?? "").startsWith("C");

      changes.push({
        path: split.path,
        oldPath: copied ? undefined : oldPath,
        status: copied ? "added" : "renamed",
      });
      continue;
    }

    if (kind === "u") {
      const split = splitFixed(record.slice(2), 9);

      if (split !== null && split.path !== "") {
        changes.push({ path: split.path, status: "modified" });
      }
    }
  }

  return changes;
}

/** Convert a workspace-relative path to a repository-relative path. */
export function repoPathOf(location: RepositoryLocation, path: string): string {
  return `${location.prefix}${path}`;
}

function relativeToPrefix(repoPath: string, prefix: string): string | null {
  if (prefix === "") {
    return repoPath;
  }
  if (!repoPath.startsWith(prefix)) {
    return null;
  }
  const rest = repoPath.slice(prefix.length);
  return rest === "" ? null : rest;
}

function inWorkspace(
  change: ReviewChange,
  prefix: string
): readonly ReviewChange[] {
  const path = relativeToPrefix(change.path, prefix);

  if (change.oldPath === undefined) {
    return path === null ? [] : [{ ...change, path }];
  }

  const oldPath = relativeToPrefix(change.oldPath, prefix);

  if (path !== null && oldPath !== null) {
    return [{ path, oldPath, status: change.status }];
  }

  if (path !== null) {
    return [{ path, status: "added" }];
  }

  if (oldPath !== null) {
    return [{ path: oldPath, status: "deleted" }];
  }

  return [];
}

/** List changed paths inside the primary directory via the Sandbox seam. */
export async function readRepositoryChanges(
  sandbox: Sandbox,
  location: RepositoryLocation
): Promise<readonly ReviewChange[]> {
  const status = await runGit(sandbox, location.root, [
    "status",
    "--porcelain=v2",
    "-z",
    "--untracked-files=all",
  ]);

  if (status.kind !== "ok") {
    throw new ApiError("INTERNAL_SERVER_ERROR", {
      cause: status.error,
      message: "git status failed",
    });
  }

  return parseStatus(textOf(status.stdout)).flatMap((change) =>
    inWorkspace(change, location.prefix)
  );
}

/** Result of reading baseline bytes from `HEAD`. */
export type BaselineRead =
  | { readonly kind: "missing" }
  | { readonly kind: "too-large" }
  | { readonly kind: "bytes"; readonly bytes: Buffer };

/** Read baseline bytes for one repository path from `HEAD` via the Sandbox seam. */
export async function readBaselineBytes(
  sandbox: Sandbox,
  location: RepositoryLocation,
  repoPath: string,
  maxBytes: number
): Promise<BaselineRead> {
  if (!location.hasHead) {
    return { kind: "missing" };
  }

  const size = await runGit(sandbox, location.root, [
    "cat-file",
    "-s",
    `HEAD:${repoPath}`,
  ]);

  if (size.kind !== "ok") {
    return { kind: "missing" };
  }

  const bytes = Number.parseInt(textOf(size.stdout).trim(), 10);

  if (!Number.isSafeInteger(bytes) || bytes < 0) {
    return { kind: "missing" };
  }
  if (bytes > maxBytes) {
    return { kind: "too-large" };
  }

  const show = await runGit(sandbox, location.root, [
    "show",
    `HEAD:${repoPath}`,
  ]);

  return show.kind === "ok"
    ? { kind: "bytes", bytes: show.stdout }
    : { kind: "missing" };
}
