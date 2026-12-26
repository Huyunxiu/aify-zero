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
  defaultDeliverableEntryPath,
  deleteUnreferencedDeliverableObjects,
  deliverableObjectPath,
  inferDeliverableKind,
} from "@workspace/agent";
import type {
  AdoptDeliverableRecordInput,
  CopyDeliverablesForForkInput,
  DeliverableStorePort,
  PresentDeliverableRecordInput,
  PresentedDeliverableResult,
} from "@workspace/agent";
import {
  DELIVERABLE_MAX_FILES,
  DELIVERABLE_MAX_REVISION_BYTES,
  normalizeDeliverableKind,
} from "@workspace/agent-client";
import type {
  DeliverableDetail,
  DeliverableFileEntry,
  DeliverableKind,
  DeliverableRevision,
  DeliverableSummary,
  SubagentDeliverableSummary,
  TurnDeliverableSummary,
} from "@workspace/agent-client";
import type {
  Database,
  DeliverableModel,
  DeliverableRevisionModel,
} from "@workspace/db";
import {
  deliverable_fork_reference_table,
  deliverable_revision_table,
  deliverable_table,
} from "@workspace/db";
import type { DeliverablesChangedData } from "@workspace/shared/ws-protocol";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";

import type { DataPaths } from "../config";
import { ApiError } from "../errors";
import { normalizeInputPath } from "../routers/workspace/workspace.paths";
import type { WorkspaceRoots } from "../routers/workspace/workspace.paths";

export interface ResolvedDeliverableFile {
  readonly absolutePath: string;
  readonly mediaType: string;
  readonly bytes: number;
  readonly filename: string;
}

export interface DeliverableDetailResult extends DeliverableDetail {
  readonly localEntryPaths: Readonly<Record<string, string>>;
}

function toRevision(row: DeliverableRevisionModel): DeliverableRevision {
  return {
    id: row.id,
    deliverableId: row.artifactId,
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

function normalizedKindOf(
  row: DeliverableModel,
  revision: DeliverableRevisionModel
): DeliverableKind {
  return normalizeDeliverableKind(row.kind, revision.files, revision.entryPath);
}

function toSummary(
  row: DeliverableModel,
  currentRevision: DeliverableRevisionModel
): DeliverableSummary {
  return {
    id: row.id,
    sessionId: row.sessionId,
    botId: row.botId,
    key: row.key,
    title: row.title,
    kind: normalizedKindOf(row, currentRevision),
    latestRevision: row.latestRevision,
    archivedAt: row.archivedAt ? row.archivedAt.getTime() : null,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
    currentRevision: toRevision(currentRevision),
  };
}

function toTurnSummary(
  deliverable: DeliverableModel,
  revision: DeliverableRevisionModel
): TurnDeliverableSummary {
  const kind = normalizedKindOf(deliverable, revision);
  const thumbPath =
    kind === "image"
      ? (revision.entryPath ?? revision.files[0]?.relativePath)
      : undefined;

  return {
    deliverableId: deliverable.id,
    key: deliverable.key,
    revisionNumber: revision.revisionNumber,
    title: deliverable.title,
    kind,
    ...(thumbPath === undefined ? {} : { thumbPath }),
  };
}

function entryFileOf(
  revision: DeliverableRevisionModel
): DeliverableFileEntry | undefined {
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
  file: DeliverableFileEntry,
  revision: Pick<DeliverableRevisionModel, "blobOwnerSessionId">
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
  mergedMap: ReadonlyMap<string, DeliverableFileEntry>,
  mergedFiles: readonly DeliverableFileEntry[],
  requestedEntryPath: string | null,
  previousEntryPath: string | null
): string | null {
  if (requestedEntryPath !== null) {
    const normalized = normalizeRelativeUrlPath(
      requestedEntryPath.replace(/^\.\/+/, "")
    );
    if (normalized === null || !mergedMap.has(normalized)) {
      throw new Error(
        `Deliverable entryPath "${requestedEntryPath}" was not found in merged files`
      );
    }
    return normalized;
  }

  if (previousEntryPath !== null && mergedMap.has(previousEntryPath)) {
    return previousEntryPath;
  }

  return defaultDeliverableEntryPath(mergedFiles);
}

function mergeIncrementalRevision(input: {
  readonly key: string;
  readonly previousRevision: DeliverableRevisionModel;
  readonly incomingFiles: readonly DeliverableFileEntry[];
  readonly incomingOwnerSessionId: string;
  readonly removePaths?: readonly string[];
  readonly requestedEntryPath: string | null;
  readonly incomingSourcePath: string | null;
}): {
  readonly files: DeliverableFileEntry[];
  readonly entryPath: string | null;
  readonly sourcePath: string | null;
  readonly totalBytes: number;
  readonly fileCount: number;
  readonly kind: DeliverableKind;
} {
  const merged = new Map<string, DeliverableFileEntry>();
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
  if (files.length > DELIVERABLE_MAX_FILES) {
    throw new Error(
      `Deliverable exceeds maximum file limit (${DELIVERABLE_MAX_FILES})`
    );
  }

  const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0);
  if (totalBytes > DELIVERABLE_MAX_REVISION_BYTES) {
    throw new Error(
      `Deliverable revision exceeds total size limit (${DELIVERABLE_MAX_REVISION_BYTES} bytes)`
    );
  }

  const entryPath = resolveMergedEntryPath(
    merged,
    files,
    input.requestedEntryPath,
    input.previousRevision.entryPath
  );
  const kind = inferDeliverableKind(files, entryPath);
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

export interface SQLiteDeliverableStoreOptions {
  readonly onChanged?: (event: DeliverablesChangedData) => void;
}

/** SQLite + filesystem implementation of the kernel Deliverable store port. */
export class SQLiteDeliverableStore implements DeliverableStorePort {
  readonly #db: Database;
  readonly #paths: Pick<DataPaths, "getSessionDir">;
  readonly #onChanged: ((event: DeliverablesChangedData) => void) | undefined;

  constructor(
    db: Database,
    paths: Pick<DataPaths, "getSessionDir">,
    options?: SQLiteDeliverableStoreOptions
  ) {
    this.#db = db;
    this.#paths = paths;
    this.#onChanged = options?.onChanged;
  }

  async present(
    input: PresentDeliverableRecordInput
  ): Promise<PresentedDeliverableResult> {
    const outcome = await this.#db.transaction(async (tx) => {
      if (input.toolCallId !== null) {
        const existingRevRows = await tx
          .select()
          .from(deliverable_revision_table)
          .where(
            and(
              eq(deliverable_revision_table.sessionId, input.sessionId),
              eq(deliverable_revision_table.toolCallId, input.toolCallId),
              isNull(deliverable_revision_table.deletedAt)
            )
          )
          .limit(1);
        const [existingRev] = existingRevRows;
        if (existingRev) {
          const rows = await tx
            .select()
            .from(deliverable_table)
            .where(
              and(
                eq(deliverable_table.id, existingRev.artifactId),
                isNull(deliverable_table.deletedAt)
              )
            )
            .limit(1);
          const [existingDeliverable] = rows;
          if (existingDeliverable) {
            return {
              idempotent: true as const,
              result: {
                deliverable: toSummary(existingDeliverable, existingRev),
                turnSummary: toTurnSummary(existingDeliverable, existingRev),
                created: false,
              },
            };
          }
        }
      }

      const now = new Date();
      const existingRows = await tx
        .select()
        .from(deliverable_table)
        .where(
          and(
            eq(deliverable_table.sessionId, input.sessionId),
            eq(deliverable_table.key, input.key),
            isNull(deliverable_table.deletedAt)
          )
        )
        .limit(1);
      const [existing] = existingRows;

      let prevRev: DeliverableRevisionModel | undefined;
      if (existing) {
        const prevRevRows = await tx
          .select()
          .from(deliverable_revision_table)
          .where(
            and(
              eq(deliverable_revision_table.artifactId, existing.id),
              isNull(deliverable_revision_table.deletedAt)
            )
          )
          .orderBy(desc(deliverable_revision_table.revisionNumber))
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
            `Deliverable "${input.key}" does not exist yet (expected baseRevision v${input.baseRevision}, current is v0).`
          );
        }
        throw new Error(
          `Deliverable "${input.key}" revision conflict: expected baseRevision v${input.baseRevision}, but latest revision is v${currentLatest}. Inspect the latest revision before retrying.`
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

      let deliverableRow: DeliverableModel;
      let revisionNumber: number;
      let created = false;

      if (existing) {
        const maxRevRows = await tx
          .select({
            maxRev: sql<number>`COALESCE(MAX(${deliverable_revision_table.revisionNumber}), 0)`,
          })
          .from(deliverable_revision_table)
          .where(eq(deliverable_revision_table.artifactId, existing.id));
        const maxRev = maxRevRows[0]?.maxRev ?? existing.latestRevision;
        revisionNumber = Math.max(existing.latestRevision, maxRev) + 1;

        const [updated] = await tx
          .update(deliverable_table)
          .set({
            title: input.title,
            kind: finalKind,
            latestRevision: revisionNumber,
            archivedAt: null,
            updatedAt: now,
          })
          .where(eq(deliverable_table.id, existing.id))
          .returning();
        if (!updated) {
          throw new Error(`Failed to update deliverable "${existing.id}"`);
        }
        deliverableRow = updated;
      } else {
        created = true;
        revisionNumber = 1;
        const [inserted] = await tx
          .insert(deliverable_table)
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
          throw new Error("Failed to insert deliverable row");
        }
        deliverableRow = inserted;
      }

      const [revisionRow] = await tx
        .insert(deliverable_revision_table)
        .values({
          id: randomUUID(),
          artifactId: deliverableRow.id,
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
        throw new Error("Failed to insert deliverable revision row");
      }

      return {
        idempotent: false as const,
        result: {
          deliverable: toSummary(deliverableRow, revisionRow),
          turnSummary: toTurnSummary(deliverableRow, revisionRow),
          created,
        },
      };
    });

    if (!outcome.idempotent) {
      this.#onChanged?.({
        sessionId: input.sessionId,
        deliverableId: outcome.result.deliverable.id,
      });
    }
    return outcome.result;
  }

  async adoptFromSubagent(
    input: AdoptDeliverableRecordInput
  ): Promise<PresentedDeliverableResult> {
    const sourceRows = await this.#db
      .select()
      .from(deliverable_table)
      .where(
        and(
          eq(deliverable_table.sessionId, input.subagentSessionId),
          eq(deliverable_table.key, input.sourceKey),
          isNull(deliverable_table.deletedAt)
        )
      )
      .limit(1);
    const [source] = sourceRows;
    if (!source) {
      throw new Error(
        `Subagent deliverable "${input.sourceKey}" was not found in session "${input.subagentSessionId}"`
      );
    }

    const revNumber = input.revisionNumber ?? source.latestRevision;
    const revRows = await this.#db
      .select()
      .from(deliverable_revision_table)
      .where(
        and(
          eq(deliverable_revision_table.artifactId, source.id),
          eq(deliverable_revision_table.revisionNumber, revNumber),
          isNull(deliverable_revision_table.deletedAt)
        )
      )
      .limit(1);
    const [sourceRevision] = revRows;
    if (!sourceRevision) {
      throw new Error(
        `Subagent deliverable "${input.sourceKey}" revision v${revNumber} was not found`
      );
    }

    return await this.present({
      sessionId: input.targetSessionId,
      botId: input.targetBotId,
      key: input.targetKey,
      title: input.targetTitle ?? source.title,
      kind: normalizedKindOf(source, sourceRevision),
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
  ): Promise<DeliverableSummary | null> {
    const rows = await this.#db
      .select()
      .from(deliverable_table)
      .where(
        and(
          eq(deliverable_table.sessionId, sessionId),
          eq(deliverable_table.key, key),
          isNull(deliverable_table.deletedAt)
        )
      )
      .limit(1);
    const [deliverable] = rows;
    if (!deliverable) {
      return null;
    }
    const [summary] = await this.#attachLatestRevisions([deliverable]);
    return summary ?? null;
  }

  async listSessionDeliverables(
    sessionId: string,
    options?: { includeArchived?: boolean }
  ): Promise<DeliverableSummary[]> {
    const conditions = [
      eq(deliverable_table.sessionId, sessionId),
      isNull(deliverable_table.deletedAt),
    ];
    if (!options?.includeArchived) {
      conditions.push(isNull(deliverable_table.archivedAt));
    }

    const deliverables = await this.#db
      .select()
      .from(deliverable_table)
      .where(and(...conditions))
      .orderBy(desc(deliverable_table.updatedAt));

    return await this.#attachLatestRevisions(deliverables);
  }

  async listSubagentDeliverables(
    sessionId: string
  ): Promise<SubagentDeliverableSummary[]> {
    const summaries = await this.listSessionDeliverables(sessionId);
    return summaries.map((item) => ({
      deliverableId: item.id,
      key: item.key,
      revisionNumber: item.latestRevision,
      title: item.title,
      kind: item.kind,
      fileCount: item.currentRevision.fileCount,
      totalBytes: item.currentRevision.totalBytes,
      sourcePath: item.currentRevision.sourcePath,
    }));
  }

  async getDetail(deliverableId: string): Promise<DeliverableDetailResult> {
    const rows = await this.#db
      .select()
      .from(deliverable_table)
      .where(
        and(
          eq(deliverable_table.id, deliverableId),
          isNull(deliverable_table.deletedAt)
        )
      )
      .limit(1);
    const [deliverable] = rows;
    if (!deliverable) {
      throw new ApiError("DELIVERABLE_NOT_FOUND", { data: { deliverableId } });
    }

    const revRows = await this.#db
      .select()
      .from(deliverable_revision_table)
      .where(
        and(
          eq(deliverable_revision_table.artifactId, deliverable.id),
          isNull(deliverable_revision_table.deletedAt)
        )
      )
      .orderBy(asc(deliverable_revision_table.revisionNumber));

    const currentRow = revRows.at(-1);
    if (!currentRow) {
      throw new ApiError("DELIVERABLE_NOT_FOUND", { data: { deliverableId } });
    }

    const localEntryPaths: Record<string, string> = {};
    for (const rev of revRows) {
      const entry = entryFileOf(rev);
      if (entry) {
        localEntryPaths[rev.id] = deliverableObjectPath(
          this.#paths.getSessionDir(fileOwnerSessionId(entry, rev)),
          entry.sha256
        );
      }
    }

    return {
      ...toSummary(deliverable, currentRow),
      revisions: revRows.map(toRevision),
      localEntryPaths,
    };
  }

  async setArchived(input: {
    deliverableId: string;
    archived: boolean;
  }): Promise<void> {
    const updated = await this.#db
      .update(deliverable_table)
      .set({
        archivedAt: input.archived ? new Date() : null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(deliverable_table.id, input.deliverableId),
          isNull(deliverable_table.deletedAt)
        )
      )
      .returning({
        id: deliverable_table.id,
        sessionId: deliverable_table.sessionId,
      });

    const [row] = updated;
    if (!row) {
      throw new ApiError("DELIVERABLE_NOT_FOUND", {
        data: { deliverableId: input.deliverableId },
      });
    }
    this.#onChanged?.({ sessionId: row.sessionId, deliverableId: row.id });
  }

  async deleteRevision(input: {
    deliverableId: string;
    revisionId: string;
  }): Promise<void> {
    const removed = await this.#db.transaction(async (tx) => {
      const revRows = await tx
        .select()
        .from(deliverable_revision_table)
        .where(
          and(
            eq(deliverable_revision_table.id, input.revisionId),
            eq(deliverable_revision_table.artifactId, input.deliverableId),
            isNull(deliverable_revision_table.deletedAt)
          )
        )
        .limit(1);
      const [rev] = revRows;
      if (!rev) {
        throw new ApiError("DELIVERABLE_REVISION_NOT_FOUND", {
          data: {
            deliverableId: input.deliverableId,
            revisionId: input.revisionId,
          },
        });
      }

      const now = new Date();
      await tx
        .update(deliverable_revision_table)
        .set({ deletedAt: now })
        .where(eq(deliverable_revision_table.id, rev.id));

      const remaining = await tx
        .select({ revisionNumber: deliverable_revision_table.revisionNumber })
        .from(deliverable_revision_table)
        .where(
          and(
            eq(deliverable_revision_table.artifactId, input.deliverableId),
            isNull(deliverable_revision_table.deletedAt)
          )
        )
        .orderBy(desc(deliverable_revision_table.revisionNumber))
        .limit(1);

      const nextLatest = remaining[0]?.revisionNumber;
      if (nextLatest === undefined) {
        await tx
          .update(deliverable_table)
          .set({ deletedAt: now, updatedAt: now })
          .where(eq(deliverable_table.id, input.deliverableId));
      } else {
        await tx
          .update(deliverable_table)
          .set({ latestRevision: nextLatest, updatedAt: now })
          .where(eq(deliverable_table.id, input.deliverableId));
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
      deliverableId: input.deliverableId,
    });
  }

  async deleteDeliverable(deliverableId: string): Promise<void> {
    const deleted = await this.#db.transaction(async (tx) => {
      const rows = await tx
        .select({
          id: deliverable_table.id,
          sessionId: deliverable_table.sessionId,
        })
        .from(deliverable_table)
        .where(
          and(
            eq(deliverable_table.id, deliverableId),
            isNull(deliverable_table.deletedAt)
          )
        )
        .limit(1);
      const [deliverable] = rows;
      if (!deliverable) {
        throw new ApiError("DELIVERABLE_NOT_FOUND", {
          data: { deliverableId },
        });
      }

      const activeRevs = await tx
        .select()
        .from(deliverable_revision_table)
        .where(
          and(
            eq(deliverable_revision_table.artifactId, deliverableId),
            isNull(deliverable_revision_table.deletedAt)
          )
        );

      const now = new Date();
      await tx
        .update(deliverable_revision_table)
        .set({ deletedAt: now })
        .where(
          and(
            eq(deliverable_revision_table.artifactId, deliverableId),
            isNull(deliverable_revision_table.deletedAt)
          )
        );
      await tx
        .update(deliverable_table)
        .set({ deletedAt: now, updatedAt: now })
        .where(eq(deliverable_table.id, deliverableId));

      return { sessionId: deliverable.sessionId, activeRevs };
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
    this.#onChanged?.({ sessionId: deleted.sessionId, deliverableId });
  }

  async copyForFork(input: CopyDeliverablesForForkInput): Promise<void> {
    const sources = await this.#db
      .select()
      .from(deliverable_table)
      .where(
        and(
          eq(deliverable_table.sessionId, input.sourceSessionId),
          isNull(deliverable_table.deletedAt)
        )
      );
    if (sources.length === 0) {
      return;
    }

    const deliverableIds = sources.map((item) => item.id);
    const sourceRevs = await this.#db
      .select()
      .from(deliverable_revision_table)
      .where(
        and(
          inArray(deliverable_revision_table.artifactId, deliverableIds),
          isNull(deliverable_revision_table.deletedAt)
        )
      );

    const matchingByDeliverable = new Map<string, DeliverableRevisionModel[]>();
    for (const rev of sourceRevs) {
      const included =
        rev.turnId !== null
          ? input.upToTurnIds.has(rev.turnId)
          : rev.createdAt.getTime() <= input.forkedAt;
      if (!included) {
        continue;
      }
      const list = matchingByDeliverable.get(rev.artifactId) ?? [];
      list.push(rev);
      matchingByDeliverable.set(rev.artifactId, list);
    }

    if (matchingByDeliverable.size === 0) {
      return;
    }

    const sourceReferences = await this.#db
      .select()
      .from(deliverable_fork_reference_table)
      .where(
        eq(deliverable_fork_reference_table.sessionId, input.sourceSessionId)
      );
    const sourceIdsByDeliverable = new Map<string, string[]>();
    for (const reference of sourceReferences) {
      const ids = sourceIdsByDeliverable.get(reference.artifactId) ?? [];
      ids.push(reference.sourceArtifactId);
      sourceIdsByDeliverable.set(reference.artifactId, ids);
    }

    await this.#db.transaction(async (tx) => {
      for (const deliverable of sources) {
        const revs = matchingByDeliverable.get(deliverable.id);
        if (!revs || revs.length === 0) {
          continue;
        }
        revs.sort((a, b) => a.revisionNumber - b.revisionNumber);
        const latestRev = revs.at(-1)!;
        const newId = randomUUID();

        await tx.insert(deliverable_table).values({
          id: newId,
          sessionId: input.targetSessionId,
          botId: input.targetBotId,
          key: deliverable.key,
          title: deliverable.title,
          kind: normalizedKindOf(deliverable, latestRev),
          latestRevision: latestRev.revisionNumber,
          archivedAt: deliverable.archivedAt,
          createdAt: deliverable.createdAt,
          updatedAt: latestRev.createdAt,
        });

        const sourceIds = new Set([
          deliverable.id,
          ...(sourceIdsByDeliverable.get(deliverable.id) ?? []),
        ]);
        for (const sourceArtifactId of sourceIds) {
          await tx.insert(deliverable_fork_reference_table).values({
            sessionId: input.targetSessionId,
            sourceArtifactId,
            artifactId: newId,
          });
        }

        for (const rev of revs) {
          await tx.insert(deliverable_revision_table).values({
            id: randomUUID(),
            artifactId: newId,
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

  /** Map source Deliverable ids to this Fork's own Deliverable ids. */
  async listForkDeliverableReferences(
    sessionId: string
  ): Promise<ReadonlyMap<string, string>> {
    const rows = await this.#db
      .select({
        sourceArtifactId: deliverable_fork_reference_table.sourceArtifactId,
        artifactId: deliverable_fork_reference_table.artifactId,
      })
      .from(deliverable_fork_reference_table)
      .innerJoin(
        deliverable_table,
        eq(deliverable_fork_reference_table.artifactId, deliverable_table.id)
      )
      .where(
        and(
          eq(deliverable_fork_reference_table.sessionId, sessionId),
          isNull(deliverable_table.deletedAt)
        )
      );

    return new Map(rows.map((row) => [row.sourceArtifactId, row.artifactId]));
  }

  async resolveRevisionFile(input: {
    sessionId: string;
    revisionId: string;
    relativePath: string;
  }): Promise<ResolvedDeliverableFile | null> {
    const normalized = normalizeRelativeUrlPath(input.relativePath);
    if (normalized === null) {
      return null;
    }

    const rows = await this.#db
      .select({ revision: deliverable_revision_table })
      .from(deliverable_revision_table)
      .innerJoin(
        deliverable_table,
        eq(deliverable_revision_table.artifactId, deliverable_table.id)
      )
      .where(
        and(
          eq(deliverable_revision_table.id, input.revisionId),
          eq(deliverable_revision_table.sessionId, input.sessionId),
          isNull(deliverable_revision_table.deletedAt),
          isNull(deliverable_table.deletedAt)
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
      absolutePath: deliverableObjectPath(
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
    deliverableId: string;
    revisionId: string;
  }): Promise<{ path: string }> {
    const revRows = await this.#db
      .select({
        revision: deliverable_revision_table,
        deliverable: deliverable_table,
      })
      .from(deliverable_revision_table)
      .innerJoin(
        deliverable_table,
        eq(deliverable_revision_table.artifactId, deliverable_table.id)
      )
      .where(
        and(
          eq(deliverable_revision_table.id, input.revisionId),
          eq(deliverable_revision_table.artifactId, input.deliverableId),
          isNull(deliverable_revision_table.deletedAt),
          isNull(deliverable_table.deletedAt)
        )
      )
      .limit(1);

    const [row] = revRows;
    if (!row || path.basename(row.revision.id) !== row.revision.id) {
      throw new ApiError("DELIVERABLE_REVISION_NOT_FOUND", {
        data: {
          deliverableId: input.deliverableId,
          revisionId: input.revisionId,
        },
      });
    }

    const entry = entryFileOf(row.revision);
    if (!entry) {
      throw new ApiError("DELIVERABLE_REVISION_NOT_FOUND", {
        data: {
          deliverableId: input.deliverableId,
          revisionId: input.revisionId,
        },
      });
    }

    const safeEntryRel = normalizeRelativeUrlPath(entry.relativePath);
    if (safeEntryRel === null) {
      throw new ApiError("DELIVERABLE_REVISION_NOT_FOUND", {
        data: {
          deliverableId: input.deliverableId,
          revisionId: input.revisionId,
        },
      });
    }

    const revisionOpenDir = path.resolve(
      this.#paths.getSessionDir(row.deliverable.sessionId),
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
      const objectPath = deliverableObjectPath(ownerSessionDir, file.sha256);
      await linkOrCopyFile(objectPath, destFile, file.bytes);
    }

    const entryDestPath = path.resolve(revisionOpenDir, safeEntryRel);
    if (!pathContains(revisionOpenDir, entryDestPath)) {
      throw new ApiError("DELIVERABLE_REVISION_NOT_FOUND", {
        data: {
          deliverableId: input.deliverableId,
          revisionId: input.revisionId,
        },
      });
    }
    return { path: entryDestPath };
  }

  async restoreRevision(input: {
    deliverableId: string;
    revisionId: string;
    targetPath?: string;
    resolveWorkspace: (sessionId: string) => Promise<WorkspaceRoots>;
  }): Promise<{ restoredPath: string; fileCount: number }> {
    const revRows = await this.#db
      .select({
        revision: deliverable_revision_table,
        deliverable: deliverable_table,
      })
      .from(deliverable_revision_table)
      .innerJoin(
        deliverable_table,
        eq(deliverable_revision_table.artifactId, deliverable_table.id)
      )
      .where(
        and(
          eq(deliverable_revision_table.id, input.revisionId),
          eq(deliverable_revision_table.artifactId, input.deliverableId),
          isNull(deliverable_revision_table.deletedAt),
          isNull(deliverable_table.deletedAt)
        )
      )
      .limit(1);

    const [row] = revRows;
    if (!row) {
      throw new ApiError("DELIVERABLE_REVISION_NOT_FOUND", {
        data: {
          deliverableId: input.deliverableId,
          revisionId: input.revisionId,
        },
      });
    }

    const destination = input.targetPath ?? row.revision.sourcePath;
    if (!destination) {
      throw new ApiError("DELIVERABLE_RESTORE_NO_TARGET", {
        data: {
          deliverableId: input.deliverableId,
          revisionId: input.revisionId,
        },
      });
    }

    const workspace = await input.resolveWorkspace(row.deliverable.sessionId);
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
        const objectPath = deliverableObjectPath(
          ownerSessionDir,
          onlyFile.sha256
        );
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
      const objectPath = deliverableObjectPath(ownerSessionDir, file.sha256);
      await copyFileCloneOrFallback(objectPath, destFile);
    }

    return {
      restoredPath: destination,
      fileCount: row.revision.files.length,
    };
  }

  async #attachLatestRevisions(
    deliverables: readonly DeliverableModel[]
  ): Promise<DeliverableSummary[]> {
    if (deliverables.length === 0) {
      return [];
    }

    const ids = deliverables.map((item) => item.id);
    const revRows = await this.#db
      .select()
      .from(deliverable_revision_table)
      .where(
        and(
          inArray(deliverable_revision_table.artifactId, ids),
          isNull(deliverable_revision_table.deletedAt)
        )
      )
      .orderBy(desc(deliverable_revision_table.revisionNumber));

    const latestById = new Map<string, DeliverableRevisionModel>();
    for (const rev of revRows) {
      if (!latestById.has(rev.artifactId)) {
        latestById.set(rev.artifactId, rev);
      }
    }

    const out: DeliverableSummary[] = [];
    for (const deliverable of deliverables) {
      const current = latestById.get(deliverable.id);
      if (!current) {
        continue;
      }
      out.push(toSummary(deliverable, current));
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
        files: deliverable_revision_table.files,
        blobOwnerSessionId: deliverable_revision_table.blobOwnerSessionId,
      })
      .from(deliverable_revision_table)
      .where(isNull(deliverable_revision_table.deletedAt));

    const referenced = new Set<string>();
    for (const row of remainingRows) {
      for (const file of row.files) {
        if (fileOwnerSessionId(file, row) === blobOwnerSessionId) {
          referenced.add(file.sha256);
        }
      }
    }

    await deleteUnreferencedDeliverableObjects(
      this.#paths.getSessionDir(blobOwnerSessionId),
      candidateDigests,
      referenced
    );
  }
}
