import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";

import { isValidMcpServerName } from "@workspace/agent/mcp";
import { DEFAULT_HOST_VERSION } from "@workspace/shared/plugin";
import type {
  InstallPlanNode,
  InstallPlanPreview,
  InstallRecord,
  PluginHookEvent,
  RegistryItemRef,
  RequestedPin,
  ResolvedPin,
  UninstallPlanPreview,
} from "@workspace/shared/plugin";

import type { DataPaths } from "../../config";
import { ApiError } from "../../errors";
import type {
  CreateInstallRecordInput,
  InstallRecordRepository,
} from "../install-record.repository";
import { loadPluginDirectory } from "../manifest-loader";
import type { LoadedPluginMcpServer } from "../manifest-loader";
import {
  mapLoadFailureToApiError,
  resolvePluginMcpRuntimeName,
  suggestFreeMcpRuntimeName,
} from "../plugin.service";
import type { PluginOverviewItem, PluginService } from "../plugin.service";
import { assertImmutableLockPin } from "../registry/integrity";
import type { RegistryService } from "../registry/registry.service";
import { resolveInstallDag } from "./dependency-resolver";
import type { PlannedInstallNode } from "./dependency-resolver";

export interface CreatePluginInstallManagerOptions {
  readonly repo: InstallRecordRepository;
  readonly paths: DataPaths;
  readonly registryService: RegistryService;
  readonly pluginService: PluginService;
  readonly assignPluginToBots?: (
    installId: string,
    botIds: readonly string[]
  ) => Promise<void>;
  /** Optional host global MCP server names used to flag standalone `runtimeName` collisions in `previewInstall`. */
  readonly listHostMcpNames?: () => Promise<readonly string[]>;
  readonly currentHostVersion?: string;
}

export interface InstallRegistryItemInput {
  readonly item: RegistryItemRef;
  readonly pin?: RequestedPin;
  readonly runtimeName?: string;
  readonly enabled?: boolean;
  readonly defaultForAllBots?: boolean;
  readonly targetBotIds?: readonly string[];
  readonly ephemeralRegistries?: ReadonlyMap<string, string>;
}

export interface InstallRegistryItemResult {
  readonly root: PluginOverviewItem;
  readonly installed: readonly PluginOverviewItem[];
  readonly reused: readonly InstallRecord[];
}

export interface UninstallWithDependenciesInput {
  readonly installId: string;
  readonly cleanupDependencyIds?: readonly string[];
  readonly deleteData?: boolean;
}

export interface UninstallWithDependenciesResult {
  readonly installId: string;
  readonly deletedIds: readonly string[];
  readonly updatedDependentIds: readonly string[];
}

function makeRevisionKey(integrity: string): string {
  const hash = createHash("sha256")
    .update(integrity)
    .digest("hex")
    .slice(0, 12);
  return `rev-${hash}`;
}

function extractRequiredConfigKeys(
  config: Record<string, { required?: boolean }> | undefined
): string[] {
  if (!config) {
    return [];
  }
  return Object.entries(config)
    .filter(([, spec]) => spec.required === true)
    .map(([key]) => key)
    .toSorted();
}

function summarizeMcpServers(
  kind: InstallRecord["kind"],
  canonicalId: string,
  pluginName: string,
  servers: readonly LoadedPluginMcpServer[],
  takenNames: ReadonlySet<string>,
  customRuntimeName?: string
) {
  return servers.map((server) => {
    const runtimeName = resolvePluginMcpRuntimeName({
      kind,
      canonicalId,
      pluginName,
      serverKey: server.serverKey,
      serverCount: servers.length,
      runtimeName: customRuntimeName,
    });
    const nameConflict = takenNames.has(runtimeName);
    const suggestedRuntimeName =
      nameConflict && kind === "mcp-server"
        ? suggestFreeMcpRuntimeName(
            runtimeName,
            takenNames,
            `${canonicalId}:${server.serverKey}`
          )
        : undefined;
    return {
      serverKey: server.serverKey,
      runtimeName,
      transportType: server.transport.type,
      ...(server.transport.type === "stdio"
        ? { command: server.transport.command }
        : { url: server.transport.url }),
      ...(nameConflict ? { nameConflict: true } : {}),
      ...(suggestedRuntimeName === undefined ? {} : { suggestedRuntimeName }),
    };
  });
}

function flattenHooks(
  hooks: Record<
    string,
    | readonly {
        id?: string;
        command: string;
        onError?: "continue" | "deny";
      }[]
    | undefined
  >
) {
  const result: {
    event: PluginHookEvent;
    id?: string;
    command: string;
    onError?: "continue" | "deny";
  }[] = [];
  for (const [event, handlers] of Object.entries(hooks)) {
    if (!handlers) {
      continue;
    }
    for (const handler of handlers) {
      result.push({
        event: event as PluginHookEvent,
        ...(handler.id === undefined ? {} : { id: handler.id }),
        command: handler.command,
        ...(handler.onError === undefined ? {} : { onError: handler.onError }),
      });
    }
  }
  return result;
}

/**
 * Single authoritative fixed-point rule collecting multi-level orphaned
 * dependency Install Records caused by uninstalling `targetInstallId`.
 *
 * - Only considers records with `installedBy === "dependency"` that currently
 *   have at least one active dependent and whose every active dependent sits
 *   inside the removal set (never touches unrelated pre-existing orphans and
 *   never includes `installedBy === "operator"` records).
 * - When `allowedIds` is supplied, restricts expansion to requested cleanup IDs.
 */
function collectCascadeOrphanDependencies(
  allRecords: readonly InstallRecord[],
  targetInstallId: string,
  allowedIds?: ReadonlySet<string>
): InstallRecord[] {
  const byId = new Map(allRecords.map((r) => [r.installId, r]));
  const removedSet = new Set<string>([targetInstallId]);
  const orphans: InstallRecord[] = [];

  let changed = true;
  while (changed) {
    changed = false;
    for (const candidate of allRecords) {
      if (removedSet.has(candidate.installId)) {
        continue;
      }
      if (allowedIds !== undefined && !allowedIds.has(candidate.installId)) {
        continue;
      }
      if (candidate.installedBy !== "dependency") {
        continue;
      }
      const activeDependents = candidate.dependents.filter((depId) =>
        byId.has(depId)
      );
      if (activeDependents.length === 0) {
        continue;
      }
      if (activeDependents.every((depId) => removedSet.has(depId))) {
        removedSet.add(candidate.installId);
        orphans.push(candidate);
        changed = true;
      }
    }
  }

  return orphans;
}

/**
 * Coordinates DAG preview, atomic staged `managed-copy` installation with
 * immutable pin verification, and reference-counted multi-level uninstall.
 *
 * Shares the single lifecycle serialization queue owned by `PluginService`.
 */
export function createPluginInstallManager(
  options: CreatePluginInstallManagerOptions
) {
  const { repo, paths, registryService, pluginService } = options;
  const currentHostVersion = options.currentHostVersion ?? DEFAULT_HOST_VERSION;

  const stageAndValidateNode = async (
    node: PlannedInstallNode,
    stagingDir: string,
    tempDataDir: string,
    customRuntimeName?: string
  ): Promise<{
    readonly finalPin: ResolvedPin;
    readonly loaded: Extract<
      ReturnType<typeof loadPluginDirectory>,
      { ok: true }
    >;
  }> => {
    mkdirSync(stagingDir, { recursive: true });
    const materialized = await node.artifact.materialize(stagingDir);
    const finalPin: ResolvedPin = {
      ...node.artifact.pin,
      ...materialized.pin,
      integrity: materialized.integrity,
    };

    assertImmutableLockPin(node.canonicalId, finalPin);

    const standaloneSkillFallbackName =
      node.artifact.kind === "skill" ? node.artifact.name : undefined;
    const loaded = loadPluginDirectory(stagingDir, {
      pluginDataDir: tempDataDir,
      currentHostVersion,
      allowStandaloneSkill: node.artifact.kind === "skill",
      ...(standaloneSkillFallbackName === undefined
        ? {}
        : { standaloneSkillFallbackName }),
      allowStandaloneMcp: node.artifact.kind === "mcp-server",
    });

    if (!loaded.ok) {
      throw mapLoadFailureToApiError(
        loaded.code,
        loaded.message,
        node.canonicalId
      );
    }

    if (
      customRuntimeName !== undefined &&
      loaded.kind === "mcp-server" &&
      !isValidMcpServerName(customRuntimeName)
    ) {
      throw new ApiError("BAD_REQUEST", {
        message: `Invalid MCP runtimeName "${customRuntimeName}".`,
      });
    }

    return { finalPin, loaded };
  };

  return {
    async previewInstall(
      input: Pick<InstallRegistryItemInput, "item" | "pin" | "runtimeName">
    ): Promise<InstallPlanPreview> {
      const existingRecords = await repo.listAll();
      const takenMcpNames = new Set<string>(await options.listHostMcpNames?.());
      for (const active of pluginService.getActiveMcpServers()) {
        takenMcpNames.add(active.name);
      }
      const dag = await resolveInstallDag({
        rootRef: input.item,
        rootPin: input.pin,
        registryService,
        existingRecords,
      });

      const previewRoot = path.join(
        paths.getPluginStagingRootDir(),
        `preview-${randomUUID()}`
      );
      mkdirSync(previewRoot, { recursive: true });

      try {
        const planNodes: InstallPlanNode[] = [];
        const allSkills: string[] = [];
        const allMcpServers: InstallPlanPreview["aggregated"]["mcpServers"] =
          [];
        const allHooks: InstallPlanPreview["aggregated"]["hooks"] = [];
        const allRequiredConfig: InstallPlanPreview["aggregated"]["requiredConfigKeys"] =
          [];

        for (const node of dag.orderedNodes) {
          if (node.action === "reuse") {
            const overview = await pluginService.get(
              node.existingRecord.installId
            );
            const skills = overview.skills.map((s) => s.name);
            const requiredConfigKeys = extractRequiredConfigKeys(
              overview.manifest?.config
            );
            const mcpServers = overview.mcpServers.map((s) => ({
              serverKey: s.serverKey,
              runtimeName: s.runtimeName,
              transportType: s.transportType,
            }));

            planNodes.push({
              canonicalId: node.canonicalId,
              name: overview.manifest?.name ?? node.canonicalId,
              kind: node.existingRecord.kind,
              action: "reuse",
              installedBy: node.existingRecord.installedBy,
              existingInstallId: node.existingRecord.installId,
              pin: node.existingRecord.pin,
              ...(node.existingRecord.source.distribution
                ? {
                    selectedDistribution:
                      node.existingRecord.source.distribution,
                  }
                : {}),
              dependencies: [...node.dependencies],
              skills,
              mcpServers,
              hooks: [],
              requiredConfigKeys,
            });
            continue;
          }

          const nodeStageDir = path.join(previewRoot, randomUUID());
          const nodeDataDir = path.join(previewRoot, `data-${randomUUID()}`);
          mkdirSync(nodeDataDir, { recursive: true });

          const isRoot = node.canonicalId === dag.rootCanonicalId;
          const customRuntimeName = isRoot ? input.runtimeName : undefined;
          const { finalPin, loaded } = await stageAndValidateNode(
            node,
            nodeStageDir,
            nodeDataDir,
            customRuntimeName
          );

          const skills = loaded.skills.map((s) => s.name);
          const mcpServers = summarizeMcpServers(
            loaded.kind,
            node.canonicalId,
            loaded.manifest.name,
            loaded.mcpServers,
            takenMcpNames,
            customRuntimeName
          );
          for (const srv of mcpServers) {
            takenMcpNames.add(srv.runtimeName);
          }
          const hooks = flattenHooks(loaded.hooks);
          const requiredConfigKeys = extractRequiredConfigKeys(
            loaded.manifest.config
          );

          allSkills.push(...skills);
          for (const srv of mcpServers) {
            allMcpServers.push({ canonicalId: node.canonicalId, ...srv });
          }
          for (const hook of hooks) {
            allHooks.push({ canonicalId: node.canonicalId, ...hook });
          }
          for (const key of requiredConfigKeys) {
            allRequiredConfig.push({ canonicalId: node.canonicalId, key });
          }

          planNodes.push({
            canonicalId: node.canonicalId,
            name: loaded.manifest.name,
            kind: loaded.kind,
            action: "install",
            installedBy: node.installedBy,
            pin: finalPin,
            ...(node.artifact.selectedDistribution
              ? { selectedDistribution: node.artifact.selectedDistribution.id }
              : {}),
            dependencies: [...node.dependencies],
            skills,
            mcpServers,
            hooks,
            requiredConfigKeys,
          });
        }

        return {
          rootCanonicalId: dag.rootCanonicalId,
          nodes: planNodes,
          aggregated: {
            skills: allSkills,
            mcpServers: allMcpServers,
            hooks: allHooks,
            requiredConfigKeys: allRequiredConfig,
          },
        };
      } finally {
        rmSync(previewRoot, { recursive: true, force: true });
      }
    },

    async install(
      input: InstallRegistryItemInput
    ): Promise<InstallRegistryItemResult> {
      return await pluginService.runSerialized(async () => {
        const existingRecords = await repo.listAll();
        const dag = await resolveInstallDag({
          rootRef: input.item,
          rootPin: input.pin,
          registryService,
          existingRecords,
          ...(input.ephemeralRegistries === undefined
            ? {}
            : { ephemeralRegistries: input.ephemeralRegistries }),
        });

        const installIdByCanonical = new Map<string, string>();
        for (const node of dag.orderedNodes) {
          installIdByCanonical.set(
            node.canonicalId,
            node.action === "reuse"
              ? node.existingRecord.installId
              : randomUUID()
          );
        }

        const txStageRoot = path.join(
          paths.getPluginStagingRootDir(),
          `tx-${randomUUID()}`
        );
        mkdirSync(txStageRoot, { recursive: true });

        const movedInstallDirs: string[] = [];
        const createdDataDirs: string[] = [];
        let dbCommitted = false;

        try {
          const preparedNew: {
            readonly node: PlannedInstallNode;
            readonly installId: string;
            readonly revision: string;
            readonly stageDir: string;
            readonly finalPin: ResolvedPin;
            readonly loaded: Extract<
              ReturnType<typeof loadPluginDirectory>,
              { ok: true }
            >;
            readonly runtimeName: string | null;
          }[] = [];

          // 1. Stage and verify every new node before mutating disk or SQLite.
          for (const node of dag.orderedNodes) {
            if (node.action !== "install") {
              continue;
            }
            const installId = installIdByCanonical.get(node.canonicalId)!;
            const stageDir = path.join(txStageRoot, installId);
            const dataDir = paths.getPluginDataDir(installId);
            const isRoot = node.canonicalId === dag.rootCanonicalId;
            const customRuntimeName = isRoot ? input.runtimeName : undefined;

            const { finalPin, loaded } = await stageAndValidateNode(
              node,
              stageDir,
              dataDir,
              customRuntimeName
            );
            const revision = makeRevisionKey(finalPin.integrity!);
            preparedNew.push({
              node,
              installId,
              revision,
              stageDir,
              finalPin,
              loaded,
              runtimeName:
                loaded.kind === "mcp-server"
                  ? (customRuntimeName ?? null)
                  : null,
            });
          }

          // 2. Move verified staged revisions into immutable `<dataDir>/plugins/<installId>/<revision>/`.
          for (const item of preparedNew) {
            const installDir = paths.getPluginInstallDir(item.installId);
            const revisionDir = paths.getPluginRevisionDir(
              item.installId,
              item.revision
            );
            mkdirSync(installDir, { recursive: true });
            movedInstallDirs.push(installDir);
            renameSync(item.stageDir, revisionDir);
            const dataDir = paths.getPluginDataDir(item.installId);
            const dataDirExisted = existsSync(dataDir);
            paths.ensurePluginDataDir(item.installId);
            if (!dataDirExisted) {
              createdDataDirs.push(dataDir);
            }
          }

          // 3. Commit all new Install Records and updated `dependents` in one repository transaction.
          const inserts: CreateInstallRecordInput[] = preparedNew.map(
            (item) => {
              const dependentInstallIds = item.node.dependedBy.map(
                (parentCanonical) => installIdByCanonical.get(parentCanonical)!
              );
              const isRoot = item.node.canonicalId === dag.rootCanonicalId;
              return {
                installId: item.installId,
                canonicalId: item.node.canonicalId,
                kind: item.loaded.kind,
                format: item.loaded.format,
                source: item.node.artifact.source,
                pin: item.finalPin,
                activeRevision: item.revision,
                previousRevision: null,
                installMode: "managed-copy",
                localPath: null,
                runtimeName: item.runtimeName,
                enabled: isRoot ? (input.enabled ?? true) : true,
                defaultForAllBots: isRoot
                  ? (input.defaultForAllBots ?? true)
                  : true,
                disabledComponents: [],
                installedBy: item.node.installedBy,
                dependents: dependentInstallIds,
                status: "active",
                errorSummary: null,
              };
            }
          );

          const dependentUpdates: {
            readonly installId: string;
            readonly dependents: readonly string[];
          }[] = [];
          const reusedRecords: InstallRecord[] = [];
          const nowMs = Date.now();

          for (const node of dag.orderedNodes) {
            if (node.action !== "reuse") {
              continue;
            }
            const addedParentIds = node.dependedBy.map(
              (parentCanonical) => installIdByCanonical.get(parentCanonical)!
            );
            const mergedDependents = [
              ...new Set([
                ...node.existingRecord.dependents,
                ...addedParentIds,
              ]),
            ];
            dependentUpdates.push({
              installId: node.existingRecord.installId,
              dependents: mergedDependents,
            });
            reusedRecords.push({
              ...node.existingRecord,
              dependents: mergedDependents,
              updatedAt: nowMs,
            });
          }

          await repo.commitInstallBatch({ inserts, dependentUpdates });
          dbCommitted = true;

          // 4. Reload newly installed records into PluginService while holding the shared lock.
          const installedOverviews: PluginOverviewItem[] = [];
          for (const item of preparedNew) {
            const overview = await pluginService.reloadUnlocked(item.installId);
            if (overview) {
              installedOverviews.push(overview);
            }
          }
          if (reusedRecords.length > 0) {
            await pluginService.refreshRecordsUnlocked(
              reusedRecords.map((r) => r.installId)
            );
          }

          const rootInstallId = installIdByCanonical.get(dag.rootCanonicalId)!;
          if (
            input.defaultForAllBots === false &&
            input.targetBotIds !== undefined &&
            input.targetBotIds.length > 0
          ) {
            await options.assignPluginToBots?.(
              rootInstallId,
              input.targetBotIds
            );
          }
          const root =
            installedOverviews.find(
              (o) => o.record.installId === rootInstallId
            ) ?? (await pluginService.get(rootInstallId));

          return {
            root,
            installed: installedOverviews,
            reused: reusedRecords,
          };
        } catch (error) {
          // Only roll back immutable revision dirs if SQLite did NOT commit.
          if (!dbCommitted) {
            for (const dir of movedInstallDirs) {
              if (existsSync(dir)) {
                rmSync(dir, { recursive: true, force: true });
              }
            }
            for (const dir of createdDataDirs) {
              if (existsSync(dir)) {
                rmSync(dir, { recursive: true, force: true });
              }
            }
          }
          throw error;
        } finally {
          if (existsSync(txStageRoot)) {
            rmSync(txStageRoot, { recursive: true, force: true });
          }
        }
      });
    },

    async previewUninstall(installId: string): Promise<UninstallPlanPreview> {
      const allRecords = await repo.listAll();
      const byId = new Map(allRecords.map((r) => [r.installId, r]));
      const target = byId.get(installId);
      if (!target) {
        throw new ApiError("PLUGIN_NOT_FOUND", { data: { installId } });
      }

      const blockedBy = target.dependents
        .map((depId) => byId.get(depId))
        .filter((rec): rec is InstallRecord => rec !== undefined)
        .map((rec) => ({
          installId: rec.installId,
          canonicalId: rec.canonicalId,
        }));

      const orphans = collectCascadeOrphanDependencies(
        allRecords,
        target.installId
      );

      return {
        installId: target.installId,
        canonicalId: target.canonicalId,
        blockedBy,
        cleanupCandidates: orphans.map((rec) => ({
          installId: rec.installId,
          canonicalId: rec.canonicalId,
          kind: rec.kind,
        })),
      };
    },

    async uninstall(
      input: UninstallWithDependenciesInput
    ): Promise<UninstallWithDependenciesResult> {
      return await pluginService.runSerialized(async () => {
        const allRecords = await repo.listAll();
        const byId = new Map(allRecords.map((r) => [r.installId, r]));
        const target = byId.get(input.installId);
        if (!target) {
          throw new ApiError("PLUGIN_NOT_FOUND", {
            data: { installId: input.installId },
          });
        }

        const activeBlockers = target.dependents
          .map((id) => byId.get(id))
          .filter((rec): rec is InstallRecord => rec !== undefined);
        if (activeBlockers.length > 0) {
          throw new ApiError("PLUGIN_HAS_DEPENDENTS", {
            data: {
              installId: target.installId,
              dependents: activeBlockers.map((r) => r.canonicalId),
            },
          });
        }

        const requestedCleanup = new Set(input.cleanupDependencyIds);
        const approvedOrphans = collectCascadeOrphanDependencies(
          allRecords,
          target.installId,
          requestedCleanup
        );
        const toDeleteIds = new Set<string>([
          target.installId,
          ...approvedOrphans.map((rec) => rec.installId),
        ]);

        const deletedIds = [...toDeleteIds];
        const dependentUpdates: {
          readonly installId: string;
          readonly dependents: readonly string[];
        }[] = [];

        for (const rec of allRecords) {
          if (toDeleteIds.has(rec.installId)) {
            continue;
          }
          const nextDependents = rec.dependents.filter(
            (depId) => !toDeleteIds.has(depId)
          );
          if (nextDependents.length !== rec.dependents.length) {
            dependentUpdates.push({
              installId: rec.installId,
              dependents: nextDependents,
            });
          }
        }

        await repo.commitUninstallBatch({
          deleteIds: deletedIds,
          dependentUpdates,
        });

        const updatedDependentIds = dependentUpdates.map((u) => u.installId);
        await pluginService.evictRecordsUnlocked(deletedIds);
        if (updatedDependentIds.length > 0) {
          await pluginService.refreshRecordsUnlocked(updatedDependentIds);
        }

        for (const deletedId of deletedIds) {
          const rec = byId.get(deletedId);
          if (rec?.installMode === "managed-copy") {
            const installDir = paths.getPluginInstallDir(deletedId);
            if (existsSync(installDir)) {
              rmSync(installDir, { recursive: true, force: true });
            }
          }
          if (input.deleteData) {
            const dataDir = paths.getPluginDataDir(deletedId);
            if (existsSync(dataDir)) {
              rmSync(dataDir, { recursive: true, force: true });
            }
          }
        }

        return {
          installId: target.installId,
          deletedIds,
          updatedDependentIds,
        };
      });
    },
  };
}

export type PluginInstallManager = ReturnType<
  typeof createPluginInstallManager
>;
