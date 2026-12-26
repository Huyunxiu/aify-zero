import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  constants,
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  stat,
  unlink,
} from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve as resolvePath,
  sep,
} from "node:path";

import {
  DELIVERABLE_MAX_FILES,
  DELIVERABLE_MAX_FILE_BYTES,
  DELIVERABLE_MAX_REVISION_BYTES,
  isDeliverableDigest,
} from "@workspace/agent-client";
import type { DeliverableFileEntry } from "@workspace/agent-client";

import { resolveToolPath } from "../utils/fs-util";
import { imageDimensions } from "../utils/image-header";
import { mediaTypeOfPath } from "./kind";

const IGNORED_DIRECTORIES = new Set([".git", "node_modules"]);
const IMAGE_HEADER_SAMPLE_BYTES = 256 * 1024;

export interface SnapshotLimits {
  readonly maxFiles?: number;
  readonly maxFileBytes?: number;
  readonly maxRevisionBytes?: number;
}

export interface SaveDeliverableSnapshotInput {
  readonly paths: readonly string[];
  readonly sessionDir: string;
  readonly allowedRoots: readonly string[];
  readonly primaryProjectDir: string;
  readonly entryPath?: string;
  readonly baseSourcePath?: string | null;
  readonly limits?: SnapshotLimits;
}

export interface SavedDeliverableSnapshot {
  readonly files: DeliverableFileEntry[];
  readonly entryPath: string | null;
  readonly sourcePath: string | null;
  readonly totalBytes: number;
  readonly fileCount: number;
}

/**
 * Directory holding immutable content-addressed Deliverable objects for a session.
 * Keeps the existing `artifacts/objects` layout so stored session files stay readable.
 */
export function deliverableObjectsDir(sessionDir: string): string {
  return join(sessionDir, "artifacts", "objects");
}

/** Object file path for one Deliverable SHA-256 digest. */
export function deliverableObjectPath(
  sessionDir: string,
  sha256: string
): string {
  if (!isDeliverableDigest(sha256)) {
    throw new Error(`deliverable: "${sha256}" is not a valid SHA-256 digest`);
  }
  return join(deliverableObjectsDir(sessionDir), sha256);
}

function isWithinRoot(realRoot: string, target: string): boolean {
  const rel = relative(realRoot, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

async function resolveAllowedRoots(
  roots: readonly string[]
): Promise<string[]> {
  return await Promise.all(
    roots.map(
      async (root) => await realpath(root).catch(() => resolvePath(root))
    )
  );
}

function assertWithinRoots(
  realPath: string,
  realRoots: readonly string[],
  displayPath: string
): void {
  if (!realRoots.some((root) => isWithinRoot(root, realPath))) {
    throw new Error(
      `Deliverable path is outside allowed roots: ${displayPath}`
    );
  }
}

function toPosixPath(value: string): string {
  return value.split(sep).join("/");
}

type DiscoveredFile = {
  readonly realPath: string;
  readonly relativePath: string;
  readonly size: number;
};

async function collectDirectoryFiles(input: {
  dirRealPath: string;
  prefix: string;
  realRoots: readonly string[];
  maxFiles: number;
  out: DiscoveredFile[];
  visited: Set<string>;
}): Promise<void> {
  input.visited.add(input.dirRealPath);
  const entries = await readdir(input.dirRealPath, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    if (IGNORED_DIRECTORIES.has(entry.name)) {
      continue;
    }

    const childPath = join(input.dirRealPath, entry.name);
    const childReal = await realpath(childPath);
    assertWithinRoots(childReal, input.realRoots, childPath);

    const childStat = await stat(childReal);
    const rel = input.prefix
      ? posix.join(input.prefix, entry.name)
      : entry.name;

    if (childStat.isDirectory()) {
      if (input.visited.has(childReal)) {
        continue;
      }
      await collectDirectoryFiles({
        dirRealPath: childReal,
        prefix: rel,
        realRoots: input.realRoots,
        maxFiles: input.maxFiles,
        out: input.out,
        visited: input.visited,
      });
    } else if (childStat.isFile()) {
      if (input.out.length >= input.maxFiles) {
        throw new Error(
          `Deliverable exceeds maximum file limit (${input.maxFiles})`
        );
      }
      input.out.push({
        realPath: childReal,
        relativePath: rel,
        size: childStat.size,
      });
    }
  }
}

async function streamSha256(filepath: string): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filepath);
    stream.on("data", (chunk) => {
      hash.update(chunk);
    });
    stream.on("error", reject);
    stream.on("end", () => {
      resolve(hash.digest("hex"));
    });
  });
}

async function copyObjectAtomic(
  sourceRealPath: string,
  targetPath: string
): Promise<void> {
  if (
    await stat(targetPath).then(
      (info) => info.isFile(),
      () => false
    )
  ) {
    return;
  }

  const temporary = `${targetPath}.${process.pid}.${Date.now()}.${Math.random()
    .toString(36)
    .slice(2)}.tmp`;

  try {
    try {
      await copyFile(sourceRealPath, temporary, constants.COPYFILE_FICLONE);
    } catch {
      await copyFile(sourceRealPath, temporary);
    }
    await rename(temporary, targetPath);
  } catch (error) {
    try {
      await unlink(temporary);
    } catch {
      // Ignore cleanup failures if the temporary file does not exist.
    }
    throw error;
  }
}

async function readImageSize(
  filepath: string,
  fileSize: number,
  mediaType: string
): Promise<{ width?: number; height?: number }> {
  if (!mediaType.startsWith("image/") || fileSize <= 0) {
    return {};
  }
  const sampleSize = Math.min(IMAGE_HEADER_SAMPLE_BYTES, fileSize);
  const buffer = Buffer.alloc(sampleSize);
  const handle = await open(filepath, "r");
  try {
    await handle.read(buffer, 0, sampleSize, 0);
  } finally {
    await handle.close();
  }
  const dims = imageDimensions(buffer);
  return dims ? { width: dims.width, height: dims.height } : {};
}

function disambiguateFiles(
  discovered: DiscoveredFile[],
  primaryRealDir: string
): DiscoveredFile[] {
  const counts = new Map<string, number>();
  for (const item of discovered) {
    counts.set(item.relativePath, (counts.get(item.relativePath) ?? 0) + 1);
  }

  const used = new Set<string>();
  return discovered.map((item, index) => {
    if (
      (counts.get(item.relativePath) ?? 0) === 1 &&
      !used.has(item.relativePath)
    ) {
      used.add(item.relativePath);
      return item;
    }

    let candidate = isWithinRoot(primaryRealDir, item.realPath)
      ? toPosixPath(relative(primaryRealDir, item.realPath))
      : item.relativePath;
    if (candidate === "" || used.has(candidate)) {
      candidate = `${index + 1}-${basename(item.realPath)}`;
    }
    used.add(candidate);
    return { ...item, relativePath: candidate };
  });
}

function resolveEntryPath(
  files: readonly DeliverableFileEntry[],
  requested?: string
): string | null {
  if (requested !== undefined && requested.trim() !== "") {
    const normalized = requested.replace(/^\.\/+/, "");
    const match = files.find((f) => f.relativePath === normalized);
    if (!match) {
      throw new Error(
        `Deliverable entryPath "${requested}" was not found in snapshotted files`
      );
    }
    return match.relativePath;
  }

  return defaultDeliverableEntryPath(files);
}

/** Pick the default entry file of a Deliverable revision when the caller names none. */
export function defaultDeliverableEntryPath(
  files: readonly Pick<DeliverableFileEntry, "relativePath">[]
): string | null {
  if (files.length === 1) {
    return files[0]?.relativePath ?? null;
  }
  if (files.some((file) => file.relativePath === "index.html")) {
    return "index.html";
  }
  if (files.some((file) => file.relativePath === "index.htm")) {
    return "index.htm";
  }
  return null;
}

async function resolveBaseSourceDirectory(
  baseSourcePath: string | null | undefined,
  primaryProjectDir: string,
  realRoots: readonly string[]
): Promise<string | null> {
  if (baseSourcePath === null || baseSourcePath === undefined) {
    return null;
  }
  const { absolute } = resolveToolPath(baseSourcePath, primaryProjectDir);
  let real: string;
  try {
    real = await realpath(absolute);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Cannot align incremental deliverable paths: base source path "${baseSourcePath}" is unavailable (${reason})`,
      { cause: error }
    );
  }
  assertWithinRoots(real, realRoots, baseSourcePath);
  const info = await stat(real);
  if (info.isDirectory()) {
    return real;
  }
  if (info.isFile()) {
    return dirname(real);
  }
  throw new Error(
    `Cannot align incremental deliverable paths: base source path "${baseSourcePath}" is not a file or directory`
  );
}

/**
 * Snapshot one or more workspace files or directories into immutable content-addressed
 * objects under `<sessionDir>/artifacts/objects/<sha256>`.
 */
export async function saveDeliverableSnapshot(
  input: SaveDeliverableSnapshotInput
): Promise<SavedDeliverableSnapshot> {
  if (input.paths.length === 0) {
    throw new Error("Deliverable snapshot requires at least one path");
  }

  const maxFiles = input.limits?.maxFiles ?? DELIVERABLE_MAX_FILES;
  const maxFileBytes = input.limits?.maxFileBytes ?? DELIVERABLE_MAX_FILE_BYTES;
  const maxRevisionBytes =
    input.limits?.maxRevisionBytes ?? DELIVERABLE_MAX_REVISION_BYTES;

  const realRoots = await resolveAllowedRoots(input.allowedRoots);
  const primaryRealDir = await realpath(input.primaryProjectDir).catch(() =>
    resolvePath(input.primaryProjectDir)
  );
  const baseSourceRealDir = await resolveBaseSourceDirectory(
    input.baseSourcePath,
    input.primaryProjectDir,
    realRoots
  );

  const discovered: DiscoveredFile[] = [];
  const multipleInputs = input.paths.length > 1;
  let singleResolvedAbsolute: string | null = null;

  for (const rawPath of input.paths) {
    const { absolute } = resolveToolPath(rawPath, input.primaryProjectDir);
    await lstat(absolute);
    const real = await realpath(absolute);
    assertWithinRoots(real, realRoots, rawPath);

    const targetStat = await stat(real);
    if (targetStat.isDirectory()) {
      if (
        IGNORED_DIRECTORIES.has(basename(real)) ||
        IGNORED_DIRECTORIES.has(basename(absolute))
      ) {
        continue;
      }
      if (!multipleInputs) {
        singleResolvedAbsolute = absolute;
      }
      let dirPrefix = multipleInputs ? basename(real) : "";
      if (baseSourceRealDir !== null && isWithinRoot(baseSourceRealDir, real)) {
        dirPrefix = toPosixPath(relative(baseSourceRealDir, real));
      }
      await collectDirectoryFiles({
        dirRealPath: real,
        prefix: dirPrefix,
        realRoots,
        maxFiles,
        out: discovered,
        visited: new Set<string>(),
      });
    } else if (targetStat.isFile()) {
      if (discovered.length >= maxFiles) {
        throw new Error(`Deliverable exceeds maximum file limit (${maxFiles})`);
      }
      if (!multipleInputs) {
        singleResolvedAbsolute = absolute;
      }
      const relativeToBase =
        baseSourceRealDir !== null && isWithinRoot(baseSourceRealDir, real)
          ? toPosixPath(relative(baseSourceRealDir, real))
          : "";
      discovered.push({
        realPath: real,
        relativePath:
          relativeToBase !== "" ? relativeToBase : basename(absolute),
        size: targetStat.size,
      });
    } else {
      throw new Error(`Unsupported deliverable path type: ${rawPath}`);
    }
  }

  if (discovered.length === 0) {
    throw new Error("Deliverable paths resolved to zero files");
  }

  const uniqueFiles = disambiguateFiles(discovered, primaryRealDir);
  let totalBytes = 0;

  for (const file of uniqueFiles) {
    if (file.size > maxFileBytes) {
      throw new Error(
        `Deliverable file "${file.relativePath}" exceeds single-file size limit (${maxFileBytes} bytes)`
      );
    }
    totalBytes += file.size;
    if (totalBytes > maxRevisionBytes) {
      throw new Error(
        `Deliverable revision exceeds total size limit (${maxRevisionBytes} bytes)`
      );
    }
  }

  await mkdir(deliverableObjectsDir(input.sessionDir), { recursive: true });

  const entries: DeliverableFileEntry[] = [];
  for (const file of uniqueFiles) {
    const sha256 = await streamSha256(file.realPath);
    const targetPath = deliverableObjectPath(input.sessionDir, sha256);
    await copyObjectAtomic(file.realPath, targetPath);

    const mediaType = mediaTypeOfPath(file.relativePath);
    const dims = await readImageSize(file.realPath, file.size, mediaType);
    entries.push({
      relativePath: file.relativePath,
      sha256,
      bytes: file.size,
      mediaType,
      ...dims,
    });
  }

  const entryPath = resolveEntryPath(entries, input.entryPath);
  const sourcePath =
    singleResolvedAbsolute === null
      ? null
      : isWithinRoot(primaryRealDir, await realpath(singleResolvedAbsolute))
        ? toPosixPath(
            relative(primaryRealDir, await realpath(singleResolvedAbsolute))
          )
        : singleResolvedAbsolute;

  return {
    files: entries,
    entryPath,
    sourcePath,
    totalBytes,
    fileCount: entries.length,
  };
}

/**
 * Delete content-addressed digest files no longer referenced by any active revision
 * in the owning session directory.
 */
export async function deleteUnreferencedDeliverableObjects(
  sessionDir: string,
  candidateDigests: readonly string[],
  referencedDigests: ReadonlySet<string>
): Promise<number> {
  let deleted = 0;
  const seen = new Set<string>();

  for (const sha256 of candidateDigests) {
    if (seen.has(sha256) || referencedDigests.has(sha256)) {
      continue;
    }
    seen.add(sha256);

    try {
      await unlink(deliverableObjectPath(sessionDir, sha256));
      deleted += 1;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  }

  return deleted;
}
