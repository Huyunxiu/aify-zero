import { randomUUID } from "node:crypto";

import { plugin_install_record_table } from "@workspace/db";
import type {
  Database,
  PluginArtifactSourceColumn,
  PluginInstallRecordModel,
} from "@workspace/db";
import type {
  ArtifactSource,
  InstallMode,
  InstallRecord,
  InstallRecordFormat,
  InstallRecordKind,
  InstallRecordStatus,
  InstalledBy,
  ResolvedPin,
} from "@workspace/shared/plugin";
import { asc, eq, inArray } from "drizzle-orm";

export interface CreateInstallRecordInput {
  readonly installId?: string;
  readonly canonicalId: string;
  readonly kind: InstallRecordKind;
  readonly format: InstallRecordFormat;
  readonly source: ArtifactSource;
  readonly previousSource?: ArtifactSource | null;
  readonly pin: ResolvedPin;
  readonly previousPin?: ResolvedPin | null;
  readonly activeRevision: string;
  readonly previousRevision: string | null;
  readonly installMode: InstallMode;
  readonly localPath: string | null;
  readonly runtimeName: string | null;
  readonly enabled: boolean;
  readonly defaultForAllBots: boolean;
  readonly disabledComponents: readonly string[];
  readonly installedBy: InstalledBy;
  readonly dependents: readonly string[];
  readonly status: InstallRecordStatus;
  readonly errorSummary: string | null;
}

export interface UpdateInstallRecordInput {
  readonly kind?: InstallRecordKind;
  readonly format?: InstallRecordFormat;
  readonly source?: ArtifactSource;
  readonly previousSource?: ArtifactSource | null;
  readonly pin?: ResolvedPin;
  readonly previousPin?: ResolvedPin | null;
  readonly activeRevision?: string;
  readonly previousRevision?: string | null;
  readonly localPath?: string | null;
  readonly runtimeName?: string | null;
  readonly enabled?: boolean;
  readonly defaultForAllBots?: boolean;
  readonly disabledComponents?: readonly string[];
  readonly dependents?: readonly string[];
  readonly status?: InstallRecordStatus;
  readonly errorSummary?: string | null;
}

export interface UpgradeRecordUpdate {
  readonly installId: string;
  readonly kind: InstallRecordKind;
  readonly format: InstallRecordFormat;
  readonly source: ArtifactSource;
  readonly previousSource: ArtifactSource | null;
  readonly pin: ResolvedPin;
  readonly previousPin: ResolvedPin | null;
  readonly activeRevision: string;
  readonly previousRevision: string | null;
  readonly disabledComponents: readonly string[];
  readonly status: InstallRecordStatus;
  readonly errorSummary: string | null;
}

export interface RollbackRecordSwap {
  readonly installId: string;
  readonly kind: InstallRecordKind;
  readonly format: InstallRecordFormat;
  readonly source: ArtifactSource;
  readonly previousSource: ArtifactSource | null;
  readonly pin: ResolvedPin;
  readonly previousPin: ResolvedPin | null;
  readonly activeRevision: string;
  readonly previousRevision: string | null;
  readonly status: InstallRecordStatus;
  readonly errorSummary: string | null;
}

function toPersistedSource(source: ArtifactSource): PluginArtifactSourceColumn {
  if (source.kind === "builtin") {
    throw new Error("Built-in plugin sources are not persisted in SQLite.");
  }
  return {
    kind: source.kind,
    locator: source.locator,
    ...(source.registryNamespace === undefined
      ? {}
      : { registryNamespace: source.registryNamespace }),
    ...(source.distribution === undefined
      ? {}
      : { distribution: source.distribution }),
  };
}

function toPersistedInstallMode(
  mode: InstallMode
): "managed-copy" | "local-link" {
  if (mode === "builtin") {
    throw new Error("Built-in plugin install mode is not persisted in SQLite.");
  }
  return mode;
}

function toInstallRecord(row: PluginInstallRecordModel): InstallRecord {
  return {
    installId: row.installId,
    canonicalId: row.canonicalId,
    kind: row.kind,
    format: row.format,
    source: row.sourceJson,
    previousSource: row.previousSourceJson ?? null,
    pin: row.pinJson,
    previousPin: row.previousPinJson ?? null,
    activeRevision: row.activeRevision,
    previousRevision: row.previousRevision,
    installMode: row.installMode,
    localPath: row.localPath,
    runtimeName: row.runtimeName,
    enabled: row.enabled,
    defaultForAllBots: row.defaultForAllBots,
    disabledComponents: row.disabledComponentsJson,
    installedBy: row.installedBy,
    dependents: row.dependentsJson,
    status: row.status,
    errorSummary: row.errorSummary,
    installedAt: row.installedAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
  };
}

/** SQLite repository for host-managed Plugin and Registry Item Install Records. */
export function createInstallRecordRepository(db: Database) {
  return {
    async listAll(): Promise<InstallRecord[]> {
      const rows = await db
        .select()
        .from(plugin_install_record_table)
        .orderBy(asc(plugin_install_record_table.installedAt));
      return rows.map(toInstallRecord);
    },

    async findById(installId: string): Promise<InstallRecord | null> {
      const [row] = await db
        .select()
        .from(plugin_install_record_table)
        .where(eq(plugin_install_record_table.installId, installId))
        .limit(1);
      return row ? toInstallRecord(row) : null;
    },

    async findByCanonicalId(
      canonicalId: string
    ): Promise<InstallRecord | null> {
      const [row] = await db
        .select()
        .from(plugin_install_record_table)
        .where(eq(plugin_install_record_table.canonicalId, canonicalId))
        .limit(1);
      return row ? toInstallRecord(row) : null;
    },

    async findByLocalPath(localPath: string): Promise<InstallRecord | null> {
      const [row] = await db
        .select()
        .from(plugin_install_record_table)
        .where(eq(plugin_install_record_table.localPath, localPath))
        .limit(1);
      return row ? toInstallRecord(row) : null;
    },

    async create(input: CreateInstallRecordInput): Promise<InstallRecord> {
      const now = new Date();
      const installId = input.installId ?? randomUUID();
      const [row] = await db
        .insert(plugin_install_record_table)
        .values({
          installId,
          canonicalId: input.canonicalId,
          kind: input.kind,
          format: input.format,
          sourceJson: toPersistedSource(input.source),
          previousSourceJson:
            input.previousSource === undefined || input.previousSource === null
              ? null
              : toPersistedSource(input.previousSource),
          pinJson: input.pin,
          previousPinJson: input.previousPin ?? null,
          activeRevision: input.activeRevision,
          previousRevision: input.previousRevision,
          installMode: toPersistedInstallMode(input.installMode),
          localPath: input.localPath,
          runtimeName: input.runtimeName,
          enabled: input.enabled,
          defaultForAllBots: input.defaultForAllBots,
          disabledComponentsJson: [...input.disabledComponents],
          installedBy: input.installedBy,
          dependentsJson: [...input.dependents],
          status: input.status,
          errorSummary: input.errorSummary,
          installedAt: now,
          updatedAt: now,
        })
        .returning();

      if (!row) {
        throw new Error("Failed to insert plugin_install_record row.");
      }
      return toInstallRecord(row);
    },

    async update(
      installId: string,
      patch: UpdateInstallRecordInput
    ): Promise<InstallRecord | null> {
      const [row] = await db
        .update(plugin_install_record_table)
        .set({
          ...(patch.kind === undefined ? {} : { kind: patch.kind }),
          ...(patch.format === undefined ? {} : { format: patch.format }),
          ...(patch.source === undefined
            ? {}
            : { sourceJson: toPersistedSource(patch.source) }),
          ...(patch.previousSource === undefined
            ? {}
            : {
                previousSourceJson:
                  patch.previousSource === null
                    ? null
                    : toPersistedSource(patch.previousSource),
              }),
          ...(patch.pin === undefined ? {} : { pinJson: patch.pin }),
          ...(patch.previousPin === undefined
            ? {}
            : { previousPinJson: patch.previousPin }),
          ...(patch.activeRevision === undefined
            ? {}
            : { activeRevision: patch.activeRevision }),
          ...(patch.previousRevision === undefined
            ? {}
            : { previousRevision: patch.previousRevision }),
          ...(patch.localPath === undefined
            ? {}
            : { localPath: patch.localPath }),
          ...(patch.runtimeName === undefined
            ? {}
            : { runtimeName: patch.runtimeName }),
          ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
          ...(patch.defaultForAllBots === undefined
            ? {}
            : { defaultForAllBots: patch.defaultForAllBots }),
          ...(patch.disabledComponents === undefined
            ? {}
            : { disabledComponentsJson: [...patch.disabledComponents] }),
          ...(patch.dependents === undefined
            ? {}
            : { dependentsJson: [...patch.dependents] }),
          ...(patch.status === undefined ? {} : { status: patch.status }),
          ...(patch.errorSummary === undefined
            ? {}
            : { errorSummary: patch.errorSummary }),
          updatedAt: new Date(),
        })
        .where(eq(plugin_install_record_table.installId, installId))
        .returning();

      return row ? toInstallRecord(row) : null;
    },

    async delete(installId: string): Promise<boolean> {
      const deleted = await db
        .delete(plugin_install_record_table)
        .where(eq(plugin_install_record_table.installId, installId))
        .returning({ installId: plugin_install_record_table.installId });
      return deleted.length > 0;
    },

    /** Atomically insert newly installed Install Records and update `dependents` on reused ones. */
    async commitInstallBatch(batch: {
      readonly inserts: readonly CreateInstallRecordInput[];
      readonly dependentUpdates: readonly {
        readonly installId: string;
        readonly dependents: readonly string[];
      }[];
    }): Promise<void> {
      const now = new Date();
      await db.transaction(async (tx) => {
        for (const input of batch.inserts) {
          await tx.insert(plugin_install_record_table).values({
            installId: input.installId ?? randomUUID(),
            canonicalId: input.canonicalId,
            kind: input.kind,
            format: input.format,
            sourceJson: toPersistedSource(input.source),
            previousSourceJson:
              input.previousSource === undefined ||
              input.previousSource === null
                ? null
                : toPersistedSource(input.previousSource),
            pinJson: input.pin,
            previousPinJson: input.previousPin ?? null,
            activeRevision: input.activeRevision,
            previousRevision: input.previousRevision,
            installMode: toPersistedInstallMode(input.installMode),
            localPath: input.localPath,
            runtimeName: input.runtimeName,
            enabled: input.enabled,
            defaultForAllBots: input.defaultForAllBots,
            disabledComponentsJson: [...input.disabledComponents],
            installedBy: input.installedBy,
            dependentsJson: [...input.dependents],
            status: input.status,
            errorSummary: input.errorSummary,
            installedAt: now,
            updatedAt: now,
          });
        }

        for (const update of batch.dependentUpdates) {
          await tx
            .update(plugin_install_record_table)
            .set({
              dependentsJson: [...update.dependents],
              updatedAt: now,
            })
            .where(eq(plugin_install_record_table.installId, update.installId));
        }
      });
    },

    /** Atomically decrement `dependents` on surviving records and delete removed Install Records. */
    async commitUninstallBatch(batch: {
      readonly deleteIds: readonly string[];
      readonly dependentUpdates: readonly {
        readonly installId: string;
        readonly dependents: readonly string[];
      }[];
    }): Promise<void> {
      const now = new Date();
      await db.transaction(async (tx) => {
        for (const update of batch.dependentUpdates) {
          await tx
            .update(plugin_install_record_table)
            .set({
              dependentsJson: [...update.dependents],
              updatedAt: now,
            })
            .where(eq(plugin_install_record_table.installId, update.installId));
        }

        if (batch.deleteIds.length > 0) {
          await tx
            .delete(plugin_install_record_table)
            .where(
              inArray(plugin_install_record_table.installId, [
                ...batch.deleteIds,
              ])
            );
        }
      });
    },

    /** Atomically commit an upgrade (root + co-staged dependencies + new dependencies + dependent refs). */
    async commitUpgradeBatch(batch: {
      readonly upgrades: readonly UpgradeRecordUpdate[];
      readonly inserts: readonly CreateInstallRecordInput[];
      readonly dependentUpdates: readonly {
        readonly installId: string;
        readonly dependents: readonly string[];
      }[];
    }): Promise<void> {
      const now = new Date();
      await db.transaction(async (tx) => {
        for (const upgrade of batch.upgrades) {
          await tx
            .update(plugin_install_record_table)
            .set({
              kind: upgrade.kind,
              format: upgrade.format,
              sourceJson: toPersistedSource(upgrade.source),
              previousSourceJson:
                upgrade.previousSource === null
                  ? null
                  : toPersistedSource(upgrade.previousSource),
              pinJson: upgrade.pin,
              previousPinJson: upgrade.previousPin,
              activeRevision: upgrade.activeRevision,
              previousRevision: upgrade.previousRevision,
              disabledComponentsJson: [...upgrade.disabledComponents],
              status: upgrade.status,
              errorSummary: upgrade.errorSummary,
              updatedAt: now,
            })
            .where(
              eq(plugin_install_record_table.installId, upgrade.installId)
            );
        }

        for (const input of batch.inserts) {
          await tx.insert(plugin_install_record_table).values({
            installId: input.installId ?? randomUUID(),
            canonicalId: input.canonicalId,
            kind: input.kind,
            format: input.format,
            sourceJson: toPersistedSource(input.source),
            previousSourceJson:
              input.previousSource === undefined ||
              input.previousSource === null
                ? null
                : toPersistedSource(input.previousSource),
            pinJson: input.pin,
            previousPinJson: input.previousPin ?? null,
            activeRevision: input.activeRevision,
            previousRevision: input.previousRevision,
            installMode: toPersistedInstallMode(input.installMode),
            localPath: input.localPath,
            runtimeName: input.runtimeName,
            enabled: input.enabled,
            defaultForAllBots: input.defaultForAllBots,
            disabledComponentsJson: [...input.disabledComponents],
            installedBy: input.installedBy,
            dependentsJson: [...input.dependents],
            status: input.status,
            errorSummary: input.errorSummary,
            installedAt: now,
            updatedAt: now,
          });
        }

        for (const update of batch.dependentUpdates) {
          await tx
            .update(plugin_install_record_table)
            .set({
              dependentsJson: [...update.dependents],
              updatedAt: now,
            })
            .where(eq(plugin_install_record_table.installId, update.installId));
        }
      });
    },

    /** Atomically swap `activeRevision <-> previousRevision` and reconcile `dependents` across swapped records. */
    async commitRollbackBatch(batch: {
      readonly swaps: readonly RollbackRecordSwap[];
      readonly dependentUpdates?: readonly {
        readonly installId: string;
        readonly dependents: readonly string[];
      }[];
    }): Promise<void> {
      const now = new Date();
      await db.transaction(async (tx) => {
        for (const swap of batch.swaps) {
          await tx
            .update(plugin_install_record_table)
            .set({
              kind: swap.kind,
              format: swap.format,
              sourceJson: toPersistedSource(swap.source),
              previousSourceJson:
                swap.previousSource === null
                  ? null
                  : toPersistedSource(swap.previousSource),
              pinJson: swap.pin,
              previousPinJson: swap.previousPin,
              activeRevision: swap.activeRevision,
              previousRevision: swap.previousRevision,
              status: swap.status,
              errorSummary: swap.errorSummary,
              updatedAt: now,
            })
            .where(eq(plugin_install_record_table.installId, swap.installId));
        }
        for (const update of batch.dependentUpdates ?? []) {
          await tx
            .update(plugin_install_record_table)
            .set({
              dependentsJson: [...update.dependents],
              updatedAt: now,
            })
            .where(eq(plugin_install_record_table.installId, update.installId));
        }
      });
    },
  };
}

export type InstallRecordRepository = ReturnType<
  typeof createInstallRecordRepository
>;
