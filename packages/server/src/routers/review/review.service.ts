/**
 * Changes View read model backed strictly by `workspace.sandbox`.
 *
 * Lists workspace changes relative to `HEAD` and reads baseline/working-tree
 * text sides without direct host `node:fs` or `node:child_process` calls.
 */
import { ApiError } from "../../errors";
import { DEFAULT_LIMITS } from "../workspace/workspace.files";
import { basenameOf, resolveRegularFile } from "../workspace/workspace.paths";
import type { WorkspaceRoots } from "../workspace/workspace.paths";
import {
  locateRepository,
  readBaselineBytes,
  readRepositoryChanges,
  repoPathOf,
} from "./review.git";
import type {
  RepositoryProbe,
  ReviewChange,
  ReviewChangeStatus,
} from "./review.git";

export type ReviewUnsupportedReason = "git-missing" | "not-a-repository";

export type ReviewFileRefusal = "binary" | "too-large";

export type ReviewChangesResult =
  | {
      readonly kind: "changes";
      readonly hasHead: boolean;
      readonly rootName: string;
      readonly changes: readonly ReviewChange[];
    }
  | { readonly kind: "unsupported"; readonly reason: ReviewUnsupportedReason };

export type ReviewFileResult =
  | {
      readonly kind: "file";
      readonly path: string;
      readonly oldPath?: string;
      readonly status: ReviewChangeStatus;
      readonly oldText: string | null;
      readonly newText: string | null;
    }
  | {
      readonly kind: "refused";
      readonly path: string;
      readonly reason: ReviewFileRefusal;
    }
  | { readonly kind: "unsupported"; readonly reason: ReviewUnsupportedReason };

function checkedPathOf(input: string): string {
  const absolute = input.startsWith("/") || /^[a-z]:/iu.test(input);
  const segments = input.split("/");
  const escaped = segments.some(
    (segment) => segment === "" || segment === "." || segment === ".."
  );

  if (absolute || escaped) {
    throw new ApiError("BAD_REQUEST", {
      message: "path must be relative to the workspace root",
    });
  }

  return input;
}

const NUL_BYTE = 0;

const DECODER = new TextDecoder("utf-8", { fatal: true });

function decodeText(bytes: Buffer): string | null {
  if (bytes.includes(NUL_BYTE)) {
    return null;
  }
  try {
    return DECODER.decode(bytes);
  } catch {
    return null;
  }
}

type SideRead =
  | { readonly kind: "missing" }
  | { readonly kind: "too-large" }
  | { readonly kind: "bytes"; readonly bytes: Buffer };

/** List changed files in the workspace primary directory via `workspace.sandbox`. */
export async function readReviewChanges(
  workspace: WorkspaceRoots
): Promise<ReviewChangesResult> {
  const probe: RepositoryProbe = await locateRepository(
    workspace.sandbox,
    workspace.primaryDir
  );

  if (probe.kind === "missing") {
    return { kind: "unsupported", reason: probe.reason };
  }

  const changes = await readRepositoryChanges(
    workspace.sandbox,
    probe.location
  );
  const rootName = basenameOf(workspace.primaryDir);

  return {
    kind: "changes",
    hasHead: probe.location.hasHead,
    rootName,
    changes,
  };
}

/** Read baseline and working-tree text for one changed file via `workspace.sandbox`. */
export async function readReviewFile(
  workspace: WorkspaceRoots,
  inputPath: string
): Promise<ReviewFileResult> {
  const path = checkedPathOf(inputPath);
  const probe = await locateRepository(workspace.sandbox, workspace.primaryDir);

  if (probe.kind === "missing") {
    return { kind: "unsupported", reason: probe.reason };
  }

  const { location } = probe;
  const changes = await readRepositoryChanges(workspace.sandbox, location);
  const change = changes.find((item) => item.path === path);

  const status = change?.status ?? "modified";
  const oldPath = change?.oldPath;

  const oldSide = await readBaselineBytes(
    workspace.sandbox,
    location,
    repoPathOf(location, oldPath ?? path),
    DEFAULT_LIMITS.maxBytes
  );
  const newSide: SideRead =
    status === "deleted"
      ? { kind: "missing" }
      : await readNewBytes(workspace, path);

  if (oldSide.kind === "too-large" || newSide.kind === "too-large") {
    return { kind: "refused", path, reason: "too-large" };
  }

  const oldText = oldSide.kind === "bytes" ? decodeText(oldSide.bytes) : null;
  const newText = newSide.kind === "bytes" ? decodeText(newSide.bytes) : null;

  if (
    (oldSide.kind === "bytes" && oldText === null) ||
    (newSide.kind === "bytes" && newText === null)
  ) {
    return { kind: "refused", path, reason: "binary" };
  }

  return {
    kind: "file",
    path,
    status,
    oldText,
    newText,
    ...(oldPath === undefined ? {} : { oldPath }),
  };
}

async function readNewBytes(
  workspace: WorkspaceRoots,
  path: string
): Promise<SideRead> {
  try {
    const target = await resolveRegularFile(workspace, path);

    if (
      target.fileInfo.size !== undefined &&
      target.fileInfo.size > DEFAULT_LIMITS.maxBytes
    ) {
      return { kind: "too-large" };
    }

    const bytes = Buffer.from(
      await workspace.sandbox.readFileBuffer(target.realPath)
    );
    if (bytes.byteLength > DEFAULT_LIMITS.maxBytes) {
      return { kind: "too-large" };
    }
    return { kind: "bytes", bytes };
  } catch (error: unknown) {
    if (error instanceof ApiError && error.code === "WORKSPACE_NOT_FOUND") {
      return { kind: "missing" };
    }
    throw error;
  }
}
