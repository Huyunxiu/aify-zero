import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  copyFile,
  link,
  lstat,
  mkdir,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import path from "node:path";

import {
  artifactObjectPath,
  defaultArtifactEntryPath,
  deleteUnreferencedArtifactObjects,
  inferArtifactKind,
} from "@workspace/agent";
import type {
  AdoptArtifactRecordInput,
  ArtifactStorePort,
  CopyArtifactsForForkInput,
  PresentArtifactRecordInput,
  PresentedArtifactResult,
} from "@workspace/agent";
import {
  ARTIFACT_MAX_FILES,
  ARTIFACT_MAX_REVISION_BYTES,
  generateSessionId,
} from "@workspace/agent-client";
import type {
  ArtifactDetail,
  ArtifactFileEntry,
  ArtifactKind,
  ArtifactRevision,
  ArtifactSummary,
  BotArtifactItem,
  SubagentArtifactSummary,
  TurnArtifactSummary,
} from "@workspace/agent-client";
import type {
  ArtifactModel,
  ArtifactRevisionModel,
  Database,
} from "@workspace/db";
import {
  artifact_fork_reference_table,
  artifact_revision_table,
  artifact_table,
  session_table,
} from "@workspace/db";
import type { ArtifactsChangedData } from "@workspace/shared/ws-protocol";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";

import type { DataPaths } from "../config";
import { ApiError } from "../errors";
import { normalizeInputPath } from "../routers/workspace/workspace.paths";
import type { WorkspaceRoots } from "../routers/workspace/workspace.paths";

export interface ResolvedArtifactFile {
  readonly absolutePath: string;
  readonly mediaType: string;
  readonly bytes: number;
  readonly filename: string;
}

export interface ArtifactDetailResult extends ArtifactDetail {
  readonly localEntryPaths: Readonly<Record<string, string>>;
}

function toRevision(row: ArtifactRevisionModel): ArtifactRevision {
  return {
    id: row.id,
    artifactId: row.artifactId,
    sessionId: row.sessionId,
    revisionNumber: row.revisionNumber,
    turnId: row.turnId,
    stepId: row.stepId,
    toolCallId: row.toolCallId,
    description: row.description,
    entryPath: row.entryPath,
    sourcePath: row.sourcePath,
    totalBytes: row.totalBytes,
    fileCount: row.fileCount,
    files: row.files,
    createdAt: row.createdAt.getTime(),
  };
}

function toSummary(
  row: ArtifactModel,
  currentRevision: ArtifactRevisionModel
): ArtifactSummary {
  return {
    id: row.id,
    sessionId: row.sessionId,
    botId: row.botId,
    key: row.key,
    title: row.title,
    kind: row.kind as ArtifactKind,
    latestRevision: row.latestRevision,
    archivedAt: row.archivedAt ? row.archivedAt.getTime() : null,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
    currentRevision: toRevision(currentRevision),
  };
}

function toTurnSummary(
  artifact: ArtifactModel,
  revision: ArtifactRevisionModel
): TurnArtifactSummary {
  const thumbPath =
    artifact.kind === "image" || artifact.kind === "gallery"
      ? (revision.entryPath ?? revision.files[0]?.relativePath)
      : undefined;

  return {
    artifactId: artifact.id,
    key: artifact.key,
    revisionNumber: revision.revisionNumber,
    title: artifact.title,
    kind: artifact.kind as ArtifactKind,
    ...(thumbPath === undefined ? {} : { thumbPath }),
  };
}

function entryFileOf(
  revision: ArtifactRevisionModel
): ArtifactFileEntry | undefined {
  if (revision.entryPath !== null) {
    const match = revision.files.find(
      (file) => file.relativePath === revision.entryPath
    );
    if (match) {
      return match;
    }
  }
  return revision.files[0];
}

function fileOwnerSessionId(
  file: ArtifactFileEntry,
  revision: Pick<ArtifactRevisionModel, "blobOwnerSessionId">
): string {
  return file.blobOwnerSessionId ?? revision.blobOwnerSessionId;
}

function normalizeRelativeUrlPath(raw: string): string | null {
  const normalized = path.posix
    .normalize(raw.replaceAll("\\", "/"))
    .replace(/^\/+/, "");
  if (
    normalized === "" ||
    normalized === "." ||
    normalized.startsWith("..") ||
    normalized.includes("\0")
  ) {
    return null;
  }
  return normalized;
}

function resolveMergedEntryPath(
  mergedMap: ReadonlyMap<string, ArtifactFileEntry>,
  mergedFiles: readonly ArtifactFileEntry[],
  requestedEntryPath: string | null,
  previousEntryPath: string | null
): string | null {
  if (requestedEntryPath !== null) {
    const normalized = normalizeRelativeUrlPath(
      requestedEntryPath.replace(/^\.\/+/, "")
    );
    if (normalized === null || !mergedMap.has(normalized)) {
      throw new Error(
        `Artifact entryPath "${requestedEntryPath}" was not found in merged files`
      );
    }
    return normalized;
  }

  if (previousEntryPath !== null && mergedMap.has(previousEntryPath)) {
    return previousEntryPath;
  }

  return defaultArtifactEntryPath(mergedFiles);
}

function mergeIncrementalRevision(input: {
  readonly key: string;
  readonly previousRevision: ArtifactRevisionModel;
  readonly incomingFiles: readonly ArtifactFileEntry[];
  readonly incomingOwnerSessionId: string;
  readonly removePaths?: readonly string[];
  readonly requestedEntryPath: string | null;
  readonly incomingSourcePath: string | null;
}): {
  readonly files: ArtifactFileEntry[];
  readonly entryPath: string | null;
  readonly sourcePath: string | null;
  readonly totalBytes: number;
  readonly fileCount: number;
  readonly kind: ArtifactKind;
} {
  const merged = new Map<string, ArtifactFileEntry>();
  for (const file of input.previousRevision.files) {
    const normalized =
      normalizeRelativeUrlPath(file.relativePath) ?? file.relativePath;
    merged.set(normalized, {
      ...file,
      relativePath: normalized,
      blobOwnerSessionId: fileOwnerSessionId(file, input.previousRevision),
    });
  }

  if (input.removePaths && input.removePaths.length > 0) {
    const missing: string[] = [];
    const toDelete: string[] = [];
    for (const rawPath of input.removePaths) {
      const normalized = normalizeRelativeUrlPath(
        rawPath.replace(/^\.\/+/, "")
      );
      if (normalized === null || !merged.has(normalized)) {
        missing.push(rawPath);
      } else {
        toDelete.push(normalized);
      }
    }
    if (missing.length > 0) {
      const available = [...merged.keys()];
      const preview = available.slice(0, 20).join(", ");
      const suffix = available.length > 20 ? ", ..." : "";
      throw new Error(
        `Cannot remove missing path(s) from "${input.key}": ${missing.join(", ")}. Available paths: ${preview}${suffix}.`
      );
    }
    for (const key of toDelete) {
      merged.delete(key);
    }
  }

  for (const file of input.incomingFiles) {
    const normalized =
      normalizeRelativeUrlPath(file.relativePath) ?? file.relativePath;
    merged.set(normalized, {
      ...file,
      relativePath: normalized,
      blobOwnerSessionId:
        file.blobOwnerSessionId ?? input.incomingOwnerSessionId,
    });
  }

  const files = [...merged.values()];
  if (files.length === 0) {
    throw new Error(
      `Incremental revision cannot remove all files from "${input.key}".`
    );
  }
  if (files.length > ARTIFACT_MAX_FILES) {
    throw new Error(
      `Artifact exceeds maximum file limit (${ARTIFACT_MAX_FILES})`
    );
  }

  const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0);
  if (totalBytes > ARTIFACT_MAX_REVISION_BYTES) {
    throw new Error(
      `Artifact revision exceeds total size limit (${ARTIFACT_MAX_REVISION_BYTES} bytes)`
    );
  }

  const entryPath = resolveMergedEntryPath(
    merged,
    files,
    input.requestedEntryPath,
    input.previousRevision.entryPath
  );
  const kind = inferArtifactKind(files, entryPath);
  const sourcePath =
    input.previousRevision.sourcePath ?? input.incomingSourcePath;

  return {
    files,
    entryPath,
    sourcePath,
    totalBytes,
    fileCount: files.length,
    kind,
  };
}

async function copyFileCloneOrFallback(
  src: string,
  dest: string
): Promise<void> {
  await mkdir(path.dirname(dest), { recursive: true });
  try {
    await copyFile(src, dest, constants.COPYFILE_FICLONE);
  } catch {
    await copyFile(src, dest);
  }
}

async function linkOrCopyFile(
  src: string,
  dest: string,
  expectedBytes: number
): Promise<void> {
  await mkdir(path.dirname(dest), { recursive: true });
  const existing = await stat(dest).catch(() => null);
  if (
    existing !== null &&
    existing.isFile() &&
    existing.size === expectedBytes
  ) {
    return;
  }

  try {
    await link(src, dest);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "EEXIST") {
      return;
    }
    if (
      code === "EXDEV" ||
      code === "EPERM" ||
      code === "EACCES" ||
      code === "ENOTSUP" ||
      code === "EMLINK"
    ) {
      await copyFileCloneOrFallback(src, dest);
      return;
    }
    throw error;
  }
}

function pathContains(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

async function assertRestoreDestinationSafe(
  workspace: WorkspaceRoots,
  destinationAbsolute: string
): Promise<void> {
  const realRoots = await Promise.all(
    workspace.roots.map(
      async (root) => await realpath(root).catch(() => path.resolve(root))
    )
  );

  let probe = destinationAbsolute;
  while (true) {
    const exists = await lstat(probe).then(
      () => true,
      () => false
    );
    if (exists) {
      const realProbe = await realpath(probe);
      if (!realRoots.some((root) => pathContains(root, realProbe))) {
        throw new ApiError("WORKSPACE_OUTSIDE", {
          data: { path: destinationAbsolute },
        });
      }
      const relativeTail = path.relative(probe, destinationAbsolute);
      const resolvedFinal = path.resolve(realProbe, relativeTail);
      if (!realRoots.some((root) => pathContains(root, resolvedFinal))) {
        throw new ApiError("WORKSPACE_OUTSIDE", {
          data: { path: destinationAbsolute },
        });
      }
      return;
    }
    const parent = path.dirname(probe);
    if (parent === probe) {
      throw new ApiError("WORKSPACE_OUTSIDE", {
        data: { path: destinationAbsolute },
      });
    }
    probe = parent;
  }
}

export interface SQLiteArtifactStoreOptions {
  readonly onChanged?: (event: ArtifactsChangedData) => void;
}

/** SQLite + filesystem implementation of the Artifact store port. */
export class SQLiteArtifactStore implements ArtifactStorePort {
  readonly #db: Database;
  readonly #paths: Pick<DataPaths, "getSessionDir">;
  readonly #onChanged: ((event: ArtifactsChangedData) => void) | undefined;

  constructor(
    db: Database,
    paths: Pick<DataPaths, "getSessionDir">,
    options?: SQLiteArtifactStoreOptions
  ) {
    this.#db = db;
    this.#paths = paths;
    this.#onChanged = options?.onChanged;
  }

  async present(
    input: PresentArtifactRecordInput
  ): Promise<PresentedArtifactResult> {
    const outcome = await this.#db.transaction(async (tx) => {
      if (input.toolCallId !== null) {
        const existingRevRows = await tx
          .select()
          .from(artifact_revision_table)
          .where(
            and(
              eq(artifact_revision_table.sessionId, input.sessionId),
              eq(artifact_revision_table.toolCallId, input.toolCallId),
              isNull(artifact_revision_table.deletedAt)
            )
          )
          .limit(1);
        const [existingRev] = existingRevRows;
        if (existingRev) {
          const artifactRows = await tx
            .select()
            .from(artifact_table)
            .where(
              and(
                eq(artifact_table.id, existingRev.artifactId),
                isNull(artifact_table.deletedAt)
              )
            )
            .limit(1);
          const [existingArtifact] = artifactRows;
          if (existingArtifact) {
            return {
              idempotent: true as const,
              result: {
                artifact: toSummary(existingArtifact, existingRev),
                turnSummary: toTurnSummary(existingArtifact, existingRev),
                created: false,
              },
            };
          }
        }
      }

      const now = new Date();
      const existingArtifacts = await tx
        .select()
        .from(artifact_table)
        .where(
          and(
            eq(artifact_table.sessionId, input.sessionId),
            eq(artifact_table.key, input.key),
            isNull(artifact_table.deletedAt)
          )
        )
        .limit(1);
      const [existing] = existingArtifacts;

      let prevRev: ArtifactRevisionModel | undefined;
      if (existing) {
        const prevRevRows = await tx
          .select()
          .from(artifact_revision_table)
          .where(
            and(
              eq(artifact_revision_table.artifactId, existing.id),
              isNull(artifact_revision_table.deletedAt)
            )
          )
          .orderBy(desc(artifact_revision_table.revisionNumber))
          .limit(1);
        [prevRev] = prevRevRows;
      }

      const currentLatest = existing?.latestRevision ?? 0;
      if (
        input.baseRevision !== undefined &&
        input.baseRevision !== currentLatest
      ) {
        if (currentLatest === 0) {
          throw new Error(
            `Artifact "${input.key}" does not exist yet (expected baseRevision v${input.baseRevision}, current is v0).`
          );
        }
        throw new Error(
          `Artifact "${input.key}" revision conflict: expected baseRevision v${input.baseRevision}, but latest revision is v${currentLatest}. Inspect the latest revision before retrying.`
        );
      }

      let finalKind = input.kind;
      let finalFiles = [...input.files];
      let finalEntryPath = input.entryPath;
      let finalSourcePath = input.sourcePath;
      let finalTotalBytes = input.totalBytes;
      let finalFileCount = input.fileCount;

      if (input.carryFromPrevious === true) {
        if (!existing || !prevRev) {
          throw new Error(
            `Cannot use carryFromPrevious on "${input.key}" because no previous revision exists.`
          );
        }
        const merged = mergeIncrementalRevision({
          key: input.key,
          previousRevision: prevRev,
          incomingFiles: input.files,
          incomingOwnerSessionId: input.blobOwnerSessionId,
          removePaths: input.removePaths,
          requestedEntryPath: input.entryPath,
          incomingSourcePath: input.sourcePath,
        });
        finalKind = merged.kind;
        finalFiles = merged.files;
        finalEntryPath = merged.entryPath;
        finalSourcePath = merged.sourcePath;
        finalTotalBytes = merged.totalBytes;
        finalFileCount = merged.fileCount;
      }

      let artifactRow: ArtifactModel;
      let revisionNumber: number;
      let created = false;

      if (existing) {
        const maxRevRows = await tx
          .select({
            maxRev: sql<number>`COALESCE(MAX(${artifact_revision_table.revisionNumber}), 0)`,
          })
          .from(artifact_revision_table)
          .where(eq(artifact_revision_table.artifactId, existing.id));
        const maxRev = maxRevRows[0]?.maxRev ?? existing.latestRevision;
        revisionNumber = Math.max(existing.latestRevision, maxRev) + 1;

        const [updated] = await tx
          .update(artifact_table)
          .set({
            title: input.title,
            kind: finalKind,
            latestRevision: revisionNumber,
            archivedAt: null,
            updatedAt: now,
          })
          .where(eq(artifact_table.id, existing.id))
          .returning();
        if (!updated) {
          throw new Error(`Failed to update artifact "${existing.id}"`);
        }
        artifactRow = updated;
      } else {
        created = true;
        revisionNumber = 1;
        const [inserted] = await tx
          .insert(artifact_table)
          .values({
            id: randomUUID(),
            sessionId: input.sessionId,
            botId: input.botId,
            key: input.key,
            title: input.title,
            kind: finalKind,
            latestRevision: 1,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        if (!inserted) {
          throw new Error("Failed to insert artifact row");
        }
        artifactRow = inserted;
      }

      const [revisionRow] = await tx
        .insert(artifact_revision_table)
        .values({
          id: randomUUID(),
          artifactId: artifactRow.id,
          sessionId: input.sessionId,
          revisionNumber,
          turnId: input.turnId,
          stepId: input.stepId,
          toolCallId: input.toolCallId,
          description: input.description,
          entryPath: finalEntryPath,
          sourcePath: finalSourcePath,
          totalBytes: finalTotalBytes,
          fileCount: finalFileCount,
          files: finalFiles,
          blobOwnerSessionId: input.blobOwnerSessionId,
          createdAt: now,
        })
        .returning();
      if (!revisionRow) {
        throw new Error("Failed to insert artifact revision row");
      }

      return {
        idempotent: false as const,
        result: {
          artifact: toSummary(artifactRow, revisionRow),
          turnSummary: toTurnSummary(artifactRow, revisionRow),
          created,
        },
      };
    });

    if (!outcome.idempotent) {
      this.#onChanged?.({
        sessionId: input.sessionId,
        artifactId: outcome.result.artifact.id,
      });
    }
    return outcome.result;
  }

  async adoptFromSubagent(
    input: AdoptArtifactRecordInput
  ): Promise<PresentedArtifactResult> {
    const sourceArtifacts = await this.#db
      .select()
      .from(artifact_table)
      .where(
        and(
          eq(artifact_table.sessionId, input.subagentSessionId),
          eq(artifact_table.key, input.sourceKey),
          isNull(artifact_table.deletedAt)
        )
      )
      .limit(1);
    const [sourceArtifact] = sourceArtifacts;
    if (!sourceArtifact) {
      throw new Error(
        `Subagent artifact "${input.sourceKey}" was not found in session "${input.subagentSessionId}"`
      );
    }

    const revNumber = input.revisionNumber ?? sourceArtifact.latestRevision;
    const revRows = await this.#db
      .select()
      .from(artifact_revision_table)
      .where(
        and(
          eq(artifact_revision_table.artifactId, sourceArtifact.id),
          eq(artifact_revision_table.revisionNumber, revNumber),
          isNull(artifact_revision_table.deletedAt)
        )
      )
      .limit(1);
    const [sourceRevision] = revRows;
    if (!sourceRevision) {
      throw new Error(
        `Subagent artifact "${input.sourceKey}" revision v${revNumber} was not found`
      );
    }

    return await this.present({
      sessionId: input.targetSessionId,
      botId: input.targetBotId,
      key: input.targetKey,
      title: input.targetTitle ?? sourceArtifact.title,
      kind: sourceArtifact.kind as ArtifactKind,
      files: sourceRevision.files,
      entryPath: sourceRevision.entryPath,
      sourcePath: sourceRevision.sourcePath,
      totalBytes: sourceRevision.totalBytes,
      fileCount: sourceRevision.fileCount,
      blobOwnerSessionId: sourceRevision.blobOwnerSessionId,
      description: input.description,
      ...(input.baseRevision === undefined
        ? {}
        : { baseRevision: input.baseRevision }),
      turnId: input.turnId,
      stepId: input.stepId,
      toolCallId: input.toolCallId,
    });
  }

  async getLatestByKey(
    sessionId: string,
    key: string
  ): Promise<ArtifactSummary | null> {
    const rows = await this.#db
      .select()
      .from(artifact_table)
      .where(
        and(
          eq(artifact_table.sessionId, sessionId),
          eq(artifact_table.key, key),
          isNull(artifact_table.deletedAt)
        )
      )
      .limit(1);
    const [artifact] = rows;
    if (!artifact) {
      return null;
    }
    const [summary] = await this.#attachLatestRevisions([artifact]);
    return summary ?? null;
  }

  async listSessionArtifacts(
    sessionId: string,
    options?: { includeArchived?: boolean }
  ): Promise<ArtifactSummary[]> {
    const conditions = [
      eq(artifact_table.sessionId, sessionId),
      isNull(artifact_table.deletedAt),
    ];
    if (!options?.includeArchived) {
      conditions.push(isNull(artifact_table.archivedAt));
    }

    const artifacts = await this.#db
      .select()
      .from(artifact_table)
      .where(and(...conditions))
      .orderBy(desc(artifact_table.updatedAt));

    return await this.#attachLatestRevisions(artifacts);
  }

  async listSubagentArtifacts(
    sessionId: string
  ): Promise<SubagentArtifactSummary[]> {
    const summaries = await this.listSessionArtifacts(sessionId);
    return summaries.map((item) => ({
      artifactId: item.id,
      key: item.key,
      revisionNumber: item.latestRevision,
      title: item.title,
      kind: item.kind,
      fileCount: item.currentRevision.fileCount,
      totalBytes: item.currentRevision.totalBytes,
      sourcePath: item.currentRevision.sourcePath,
    }));
  }

  async listByBot(input: {
    botId: string;
    kind?: ArtifactKind;
    includeArchived?: boolean;
    limit?: number;
  }): Promise<BotArtifactItem[]> {
    const conditions = [
      eq(artifact_table.botId, input.botId),
      isNull(artifact_table.deletedAt),
      isNull(session_table.deletedAt),
    ];
    if (input.kind !== undefined) {
      conditions.push(eq(artifact_table.kind, input.kind));
    }
    if (!input.includeArchived) {
      conditions.push(isNull(artifact_table.archivedAt));
    }

    const rows = await this.#db
      .select({
        artifact: artifact_table,
        sessionTitle: session_table.title,
        sessionKind: session_table.kind,
      })
      .from(artifact_table)
      .innerJoin(session_table, eq(artifact_table.sessionId, session_table.id))
      .where(and(...conditions))
      .orderBy(desc(artifact_table.updatedAt))
      .limit(input.limit ?? 100);

    const summaries = await this.#attachLatestRevisions(
      rows.map((row) => row.artifact)
    );
    const metaById = new Map(
      rows.map((row) => [
        row.artifact.id,
        {
          sessionTitle: row.sessionTitle,
          sessionKind: row.sessionKind,
        },
      ])
    );

    const out: BotArtifactItem[] = [];
    for (const summary of summaries) {
      const meta = metaById.get(summary.id);
      if (!meta) {
        continue;
      }
      out.push({
        ...summary,
        sessionTitle: meta.sessionTitle,
        sessionKind: meta.sessionKind,
      });
    }
    return out;
  }

  async getDetail(artifactId: string): Promise<ArtifactDetailResult> {
    const artifactRows = await this.#db
      .select()
      .from(artifact_table)
      .where(
        and(eq(artifact_table.id, artifactId), isNull(artifact_table.deletedAt))
      )
      .limit(1);
    const [artifact] = artifactRows;
    if (!artifact) {
      throw new ApiError("ARTIFACT_NOT_FOUND", { data: { artifactId } });
    }

    const revRows = await this.#db
      .select()
      .from(artifact_revision_table)
      .where(
        and(
          eq(artifact_revision_table.artifactId, artifact.id),
          isNull(artifact_revision_table.deletedAt)
        )
      )
      .orderBy(asc(artifact_revision_table.revisionNumber));

    const currentRow = revRows.at(-1);
    if (!currentRow) {
      throw new ApiError("ARTIFACT_NOT_FOUND", { data: { artifactId } });
    }

    const localEntryPaths: Record<string, string> = {};
    for (const rev of revRows) {
      const entry = entryFileOf(rev);
      if (entry) {
        localEntryPaths[rev.id] = artifactObjectPath(
          this.#paths.getSessionDir(fileOwnerSessionId(entry, rev)),
          entry.sha256
        );
      }
    }

    return {
      ...toSummary(artifact, currentRow),
      revisions: revRows.map(toRevision),
      localEntryPaths,
    };
  }

  async setArchived(input: {
    artifactId: string;
    archived: boolean;
  }): Promise<void> {
    const updated = await this.#db
      .update(artifact_table)
      .set({
        archivedAt: input.archived ? new Date() : null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(artifact_table.id, input.artifactId),
          isNull(artifact_table.deletedAt)
        )
      )
      .returning({
        id: artifact_table.id,
        sessionId: artifact_table.sessionId,
      });

    const [row] = updated;
    if (!row) {
      throw new ApiError("ARTIFACT_NOT_FOUND", {
        data: { artifactId: input.artifactId },
      });
    }
    this.#onChanged?.({ sessionId: row.sessionId, artifactId: row.id });
  }

  async deleteRevision(input: {
    artifactId: string;
    revisionId: string;
  }): Promise<void> {
    const removed = await this.#db.transaction(async (tx) => {
      const revRows = await tx
        .select()
        .from(artifact_revision_table)
        .where(
          and(
            eq(artifact_revision_table.id, input.revisionId),
            eq(artifact_revision_table.artifactId, input.artifactId),
            isNull(artifact_revision_table.deletedAt)
          )
        )
        .limit(1);
      const [rev] = revRows;
      if (!rev) {
        throw new ApiError("ARTIFACT_REVISION_NOT_FOUND", {
          data: {
            artifactId: input.artifactId,
            revisionId: input.revisionId,
          },
        });
      }

      const now = new Date();
      await tx
        .update(artifact_revision_table)
        .set({ deletedAt: now })
        .where(eq(artifact_revision_table.id, rev.id));

      const remaining = await tx
        .select({ revisionNumber: artifact_revision_table.revisionNumber })
        .from(artifact_revision_table)
        .where(
          and(
            eq(artifact_revision_table.artifactId, input.artifactId),
            isNull(artifact_revision_table.deletedAt)
          )
        )
        .orderBy(desc(artifact_revision_table.revisionNumber))
        .limit(1);

      const nextLatest = remaining[0]?.revisionNumber;
      if (nextLatest === undefined) {
        await tx
          .update(artifact_table)
          .set({ deletedAt: now, updatedAt: now })
          .where(eq(artifact_table.id, input.artifactId));
      } else {
        await tx
          .update(artifact_table)
          .set({ latestRevision: nextLatest, updatedAt: now })
          .where(eq(artifact_table.id, input.artifactId));
      }

      return rev;
    });

    const digestsByOwner = new Map<string, string[]>();
    for (const file of removed.files) {
      const owner = fileOwnerSessionId(file, removed);
      const list = digestsByOwner.get(owner) ?? [];
      list.push(file.sha256);
      digestsByOwner.set(owner, list);
    }
    await this.#cleanupRevisionOpenCache(removed.sessionId, removed.id);
    for (const [ownerSessionId, digests] of digestsByOwner) {
      await this.#cleanupUnreferencedDigests(ownerSessionId, digests);
    }
    this.#onChanged?.({
      sessionId: removed.sessionId,
      artifactId: input.artifactId,
    });
  }

  async deleteArtifact(artifactId: string): Promise<void> {
    const deleted = await this.#db.transaction(async (tx) => {
      const artifactRows = await tx
        .select({
          id: artifact_table.id,
          sessionId: artifact_table.sessionId,
        })
        .from(artifact_table)
        .where(
          and(
            eq(artifact_table.id, artifactId),
            isNull(artifact_table.deletedAt)
          )
        )
        .limit(1);
      const [artifact] = artifactRows;
      if (!artifact) {
        throw new ApiError("ARTIFACT_NOT_FOUND", { data: { artifactId } });
      }

      const activeRevs = await tx
        .select()
        .from(artifact_revision_table)
        .where(
          and(
            eq(artifact_revision_table.artifactId, artifactId),
            isNull(artifact_revision_table.deletedAt)
          )
        );

      const now = new Date();
      await tx
        .update(artifact_revision_table)
        .set({ deletedAt: now })
        .where(
          and(
            eq(artifact_revision_table.artifactId, artifactId),
            isNull(artifact_revision_table.deletedAt)
          )
        );
      await tx
        .update(artifact_table)
        .set({ deletedAt: now, updatedAt: now })
        .where(eq(artifact_table.id, artifactId));

      return { sessionId: artifact.sessionId, activeRevs };
    });

    const digestsByOwner = new Map<string, string[]>();
    for (const rev of deleted.activeRevs) {
      for (const file of rev.files) {
        const owner = fileOwnerSessionId(file, rev);
        const list = digestsByOwner.get(owner) ?? [];
        list.push(file.sha256);
        digestsByOwner.set(owner, list);
      }
    }

    for (const rev of deleted.activeRevs) {
      await this.#cleanupRevisionOpenCache(rev.sessionId, rev.id);
    }
    for (const [ownerSessionId, digests] of digestsByOwner) {
      await this.#cleanupUnreferencedDigests(ownerSessionId, digests);
    }
    this.#onChanged?.({ sessionId: deleted.sessionId, artifactId });
  }

  async copyForFork(input: CopyArtifactsForForkInput): Promise<void> {
    const sourceArtifacts = await this.#db
      .select()
      .from(artifact_table)
      .where(
        and(
          eq(artifact_table.sessionId, input.sourceSessionId),
          isNull(artifact_table.deletedAt)
        )
      );
    if (sourceArtifacts.length === 0) {
      return;
    }

    const artifactIds = sourceArtifacts.map((item) => item.id);
    const sourceRevs = await this.#db
      .select()
      .from(artifact_revision_table)
      .where(
        and(
          inArray(artifact_revision_table.artifactId, artifactIds),
          isNull(artifact_revision_table.deletedAt)
        )
      );

    const matchingByArtifact = new Map<string, ArtifactRevisionModel[]>();
    for (const rev of sourceRevs) {
      const included =
        rev.turnId !== null
          ? input.upToTurnIds.has(rev.turnId)
          : rev.createdAt.getTime() <= input.forkedAt;
      if (!included) {
        continue;
      }
      const list = matchingByArtifact.get(rev.artifactId) ?? [];
      list.push(rev);
      matchingByArtifact.set(rev.artifactId, list);
    }

    if (matchingByArtifact.size === 0) {
      return;
    }

    const sourceReferences = await this.#db
      .select()
      .from(artifact_fork_reference_table)
      .where(
        eq(artifact_fork_reference_table.sessionId, input.sourceSessionId)
      );
    const sourceIdsByArtifact = new Map<string, string[]>();
    for (const reference of sourceReferences) {
      const ids = sourceIdsByArtifact.get(reference.artifactId) ?? [];
      ids.push(reference.sourceArtifactId);
      sourceIdsByArtifact.set(reference.artifactId, ids);
    }

    await this.#db.transaction(async (tx) => {
      for (const artifact of sourceArtifacts) {
        const revs = matchingByArtifact.get(artifact.id);
        if (!revs || revs.length === 0) {
          continue;
        }
        revs.sort((a, b) => a.revisionNumber - b.revisionNumber);
        const latestRev = revs.at(-1)!;
        const newArtifactId = randomUUID();

        await tx.insert(artifact_table).values({
          id: newArtifactId,
          sessionId: input.targetSessionId,
          botId: input.targetBotId,
          key: artifact.key,
          title: artifact.title,
          kind: artifact.kind,
          latestRevision: latestRev.revisionNumber,
          archivedAt: artifact.archivedAt,
          createdAt: artifact.createdAt,
          updatedAt: latestRev.createdAt,
        });

        const sourceIds = new Set([
          artifact.id,
          ...(sourceIdsByArtifact.get(artifact.id) ?? []),
        ]);
        for (const sourceArtifactId of sourceIds) {
          await tx.insert(artifact_fork_reference_table).values({
            sessionId: input.targetSessionId,
            sourceArtifactId,
            artifactId: newArtifactId,
          });
        }

        for (const rev of revs) {
          await tx.insert(artifact_revision_table).values({
            id: randomUUID(),
            artifactId: newArtifactId,
            sessionId: input.targetSessionId,
            revisionNumber: rev.revisionNumber,
            turnId: rev.turnId,
            stepId: rev.stepId,
            toolCallId: rev.toolCallId,
            description: rev.description,
            entryPath: rev.entryPath,
            sourcePath: rev.sourcePath,
            totalBytes: rev.totalBytes,
            fileCount: rev.fileCount,
            files: rev.files,
            blobOwnerSessionId: rev.blobOwnerSessionId,
            createdAt: rev.createdAt,
          });
        }
      }
    });
  }

  /**
   * Source Artifact ids that this Fork maps to its own Artifact ids.
   *
   * A Fork reads inherited turns from the sessions it forked from. Those turns
   * carry the source Artifact ids, so a reader resolves each id here before it
   * returns a summary or a step. An Artifact that the Fork deleted does not
   * resolve.
   */
  async listForkArtifactReferences(
    sessionId: string
  ): Promise<ReadonlyMap<string, string>> {
    const rows = await this.#db
      .select({
        sourceArtifactId: artifact_fork_reference_table.sourceArtifactId,
        artifactId: artifact_fork_reference_table.artifactId,
      })
      .from(artifact_fork_reference_table)
      .innerJoin(
        artifact_table,
        eq(artifact_fork_reference_table.artifactId, artifact_table.id)
      )
      .where(
        and(
          eq(artifact_fork_reference_table.sessionId, sessionId),
          isNull(artifact_table.deletedAt)
        )
      );

    return new Map(rows.map((row) => [row.sourceArtifactId, row.artifactId]));
  }

  async resolveRevisionFile(input: {
    sessionId: string;
    revisionId: string;
    relativePath: string;
  }): Promise<ResolvedArtifactFile | null> {
    const normalized = normalizeRelativeUrlPath(input.relativePath);
    if (normalized === null) {
      return null;
    }

    const rows = await this.#db
      .select({ revision: artifact_revision_table })
      .from(artifact_revision_table)
      .innerJoin(
        artifact_table,
        eq(artifact_revision_table.artifactId, artifact_table.id)
      )
      .where(
        and(
          eq(artifact_revision_table.id, input.revisionId),
          eq(artifact_revision_table.sessionId, input.sessionId),
          isNull(artifact_revision_table.deletedAt),
          isNull(artifact_table.deletedAt)
        )
      )
      .limit(1);

    const revision = rows[0]?.revision;
    if (!revision) {
      return null;
    }

    const file = revision.files.find(
      (entry) => normalizeRelativeUrlPath(entry.relativePath) === normalized
    );
    if (!file) {
      return null;
    }

    return {
      absolutePath: artifactObjectPath(
        this.#paths.getSessionDir(fileOwnerSessionId(file, revision)),
        file.sha256
      ),
      mediaType: file.mediaType,
      bytes: file.bytes,
      filename: path.basename(file.relativePath),
    };
  }

  /** Materialize a revision into named files so system apps open the real extension. */
  async prepareLocalOpen(input: {
    artifactId: string;
    revisionId: string;
  }): Promise<{ path: string }> {
    const revRows = await this.#db
      .select({
        revision: artifact_revision_table,
        artifact: artifact_table,
      })
      .from(artifact_revision_table)
      .innerJoin(
        artifact_table,
        eq(artifact_revision_table.artifactId, artifact_table.id)
      )
      .where(
        and(
          eq(artifact_revision_table.id, input.revisionId),
          eq(artifact_revision_table.artifactId, input.artifactId),
          isNull(artifact_revision_table.deletedAt),
          isNull(artifact_table.deletedAt)
        )
      )
      .limit(1);

    const [row] = revRows;
    if (!row || path.basename(row.revision.id) !== row.revision.id) {
      throw new ApiError("ARTIFACT_REVISION_NOT_FOUND", {
        data: { artifactId: input.artifactId, revisionId: input.revisionId },
      });
    }

    const entry = entryFileOf(row.revision);
    if (!entry) {
      throw new ApiError("ARTIFACT_REVISION_NOT_FOUND", {
        data: { artifactId: input.artifactId, revisionId: input.revisionId },
      });
    }

    const safeEntryRel = normalizeRelativeUrlPath(entry.relativePath);
    if (safeEntryRel === null) {
      throw new ApiError("ARTIFACT_REVISION_NOT_FOUND", {
        data: { artifactId: input.artifactId, revisionId: input.revisionId },
      });
    }

    const revisionOpenDir = path.resolve(
      this.#paths.getSessionDir(row.artifact.sessionId),
      "artifacts",
      "open",
      row.revision.id
    );

    for (const file of row.revision.files) {
      const safeRel = normalizeRelativeUrlPath(file.relativePath);
      if (safeRel === null) {
        continue;
      }
      const destFile = path.resolve(revisionOpenDir, safeRel);
      if (!pathContains(revisionOpenDir, destFile)) {
        continue;
      }
      const ownerSessionDir = this.#paths.getSessionDir(
        fileOwnerSessionId(file, row.revision)
      );
      const objectPath = artifactObjectPath(ownerSessionDir, file.sha256);
      await linkOrCopyFile(objectPath, destFile, file.bytes);
    }

    const entryDestPath = path.resolve(revisionOpenDir, safeEntryRel);
    if (!pathContains(revisionOpenDir, entryDestPath)) {
      throw new ApiError("ARTIFACT_REVISION_NOT_FOUND", {
        data: { artifactId: input.artifactId, revisionId: input.revisionId },
      });
    }
    return { path: entryDestPath };
  }

  async restoreRevision(input: {
    artifactId: string;
    revisionId: string;
    targetPath?: string;
    resolveWorkspace: (sessionId: string) => Promise<WorkspaceRoots>;
  }): Promise<{ restoredPath: string; fileCount: number }> {
    const revRows = await this.#db
      .select({
        revision: artifact_revision_table,
        artifact: artifact_table,
      })
      .from(artifact_revision_table)
      .innerJoin(
        artifact_table,
        eq(artifact_revision_table.artifactId, artifact_table.id)
      )
      .where(
        and(
          eq(artifact_revision_table.id, input.revisionId),
          eq(artifact_revision_table.artifactId, input.artifactId),
          isNull(artifact_revision_table.deletedAt),
          isNull(artifact_table.deletedAt)
        )
      )
      .limit(1);

    const [row] = revRows;
    if (!row) {
      throw new ApiError("ARTIFACT_REVISION_NOT_FOUND", {
        data: { artifactId: input.artifactId, revisionId: input.revisionId },
      });
    }

    const destination = input.targetPath ?? row.revision.sourcePath;
    if (!destination) {
      throw new ApiError("ARTIFACT_RESTORE_NO_TARGET", {
        data: { artifactId: input.artifactId, revisionId: input.revisionId },
      });
    }

    const workspace = await input.resolveWorkspace(row.artifact.sessionId);
    const targetAbsolute = normalizeInputPath(workspace, destination);
    await assertRestoreDestinationSafe(workspace, targetAbsolute);

    const isSingleFileTarget =
      row.revision.files.length === 1 &&
      !destination.endsWith("/") &&
      !(await stat(targetAbsolute).then(
        (s) => s.isDirectory(),
        () => false
      ));

    if (isSingleFileTarget) {
      const [onlyFile] = row.revision.files;
      if (onlyFile) {
        const ownerSessionDir = this.#paths.getSessionDir(
          fileOwnerSessionId(onlyFile, row.revision)
        );
        const objectPath = artifactObjectPath(ownerSessionDir, onlyFile.sha256);
        await copyFileCloneOrFallback(objectPath, targetAbsolute);
      }
      return { restoredPath: destination, fileCount: 1 };
    }

    for (const file of row.revision.files) {
      const safeRel = normalizeRelativeUrlPath(file.relativePath);
      if (safeRel === null) {
        continue;
      }
      const destFile = path.resolve(targetAbsolute, safeRel);
      const relCheck = path.relative(targetAbsolute, destFile);
      if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
        throw new ApiError("WORKSPACE_OUTSIDE", { data: { path: destFile } });
      }
      await assertRestoreDestinationSafe(workspace, destFile);
      const ownerSessionDir = this.#paths.getSessionDir(
        fileOwnerSessionId(file, row.revision)
      );
      const objectPath = artifactObjectPath(ownerSessionDir, file.sha256);
      await copyFileCloneOrFallback(objectPath, destFile);
    }

    return {
      restoredPath: destination,
      fileCount: row.revision.files.length,
    };
  }

  async adoptIntoSession(input: {
    sourceArtifactId: string;
    sourceRevisionId?: string;
    targetSessionId?: string;
    botId?: string;
    key?: string;
    title?: string;
  }): Promise<{ sessionId: string; artifact: ArtifactSummary }> {
    const sourceArtifacts = await this.#db
      .select()
      .from(artifact_table)
      .where(
        and(
          eq(artifact_table.id, input.sourceArtifactId),
          isNull(artifact_table.deletedAt)
        )
      )
      .limit(1);
    const [sourceArtifact] = sourceArtifacts;
    if (!sourceArtifact) {
      throw new ApiError("ARTIFACT_NOT_FOUND", {
        data: { artifactId: input.sourceArtifactId },
      });
    }

    const revRows = await this.#db
      .select()
      .from(artifact_revision_table)
      .where(
        and(
          eq(artifact_revision_table.artifactId, sourceArtifact.id),
          ...(input.sourceRevisionId === undefined
            ? [
                eq(
                  artifact_revision_table.revisionNumber,
                  sourceArtifact.latestRevision
                ),
              ]
            : [eq(artifact_revision_table.id, input.sourceRevisionId)]),
          isNull(artifact_revision_table.deletedAt)
        )
      )
      .limit(1);
    const [sourceRevision] = revRows;
    if (!sourceRevision) {
      throw new ApiError("ARTIFACT_REVISION_NOT_FOUND", {
        data: {
          artifactId: sourceArtifact.id,
          revisionId:
            input.sourceRevisionId ?? String(sourceArtifact.latestRevision),
        },
      });
    }

    let resolvedSessionId = input.targetSessionId;
    let resolvedBotId = input.botId ?? sourceArtifact.botId;

    if (resolvedSessionId !== undefined) {
      const targetSessionRows = await this.#db
        .select()
        .from(session_table)
        .where(
          and(
            eq(session_table.id, resolvedSessionId),
            isNull(session_table.deletedAt)
          )
        )
        .limit(1);
      const [targetSession] = targetSessionRows;
      if (!targetSession) {
        throw new ApiError("SESSION_NOT_FOUND", {
          data: { sessionId: resolvedSessionId },
        });
      }
      resolvedBotId = targetSession.botId;
    } else {
      resolvedSessionId = generateSessionId();
      const now = new Date();
      await this.#db.insert(session_table).values({
        id: resolvedSessionId,
        title: input.title ?? sourceArtifact.title,
        metadata: {},
        botId: resolvedBotId,
        kind: "main",
        status: "idle",
        createdAt: now,
        updatedAt: now,
      });
    }

    const presented = await this.present({
      sessionId: resolvedSessionId,
      botId: resolvedBotId,
      key: input.key ?? sourceArtifact.key,
      title: input.title ?? sourceArtifact.title,
      kind: sourceArtifact.kind as ArtifactKind,
      files: sourceRevision.files,
      entryPath: sourceRevision.entryPath,
      sourcePath: sourceRevision.sourcePath,
      totalBytes: sourceRevision.totalBytes,
      fileCount: sourceRevision.fileCount,
      blobOwnerSessionId: sourceRevision.blobOwnerSessionId,
      description: sourceRevision.description,
      turnId: null,
      stepId: null,
      toolCallId: null,
    });

    return {
      sessionId: resolvedSessionId,
      artifact: presented.artifact,
    };
  }

  async #attachLatestRevisions(
    artifacts: readonly ArtifactModel[]
  ): Promise<ArtifactSummary[]> {
    if (artifacts.length === 0) {
      return [];
    }

    const ids = artifacts.map((item) => item.id);
    const revRows = await this.#db
      .select()
      .from(artifact_revision_table)
      .where(
        and(
          inArray(artifact_revision_table.artifactId, ids),
          isNull(artifact_revision_table.deletedAt)
        )
      )
      .orderBy(desc(artifact_revision_table.revisionNumber));

    const latestByArtifact = new Map<string, ArtifactRevisionModel>();
    for (const rev of revRows) {
      if (!latestByArtifact.has(rev.artifactId)) {
        latestByArtifact.set(rev.artifactId, rev);
      }
    }

    const out: ArtifactSummary[] = [];
    for (const artifact of artifacts) {
      const current = latestByArtifact.get(artifact.id);
      if (!current) {
        continue;
      }
      out.push(toSummary(artifact, current));
    }
    return out;
  }

  async #cleanupRevisionOpenCache(
    sessionId: string,
    revisionId: string
  ): Promise<void> {
    if (path.basename(revisionId) !== revisionId) {
      return;
    }
    const revisionOpenDir = path.join(
      this.#paths.getSessionDir(sessionId),
      "artifacts",
      "open",
      revisionId
    );
    try {
      await rm(revisionOpenDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup failures so revision deletion still completes.
    }
  }

  async #cleanupUnreferencedDigests(
    blobOwnerSessionId: string,
    candidateDigests: readonly string[]
  ): Promise<void> {
    if (candidateDigests.length === 0) {
      return;
    }

    const remainingRows = await this.#db
      .select({
        files: artifact_revision_table.files,
        blobOwnerSessionId: artifact_revision_table.blobOwnerSessionId,
      })
      .from(artifact_revision_table)
      .where(isNull(artifact_revision_table.deletedAt));

    const referenced = new Set<string>();
    for (const row of remainingRows) {
      for (const file of row.files) {
        if (fileOwnerSessionId(file, row) === blobOwnerSessionId) {
          referenced.add(file.sha256);
        }
      }
    }

    await deleteUnreferencedArtifactObjects(
      this.#paths.getSessionDir(blobOwnerSessionId),
      candidateDigests,
      referenced
    );
  }
}
