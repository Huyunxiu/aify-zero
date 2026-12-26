import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";

import { isValidMcpServerName } from "@workspace/agent/mcp";
import {
  compareSemver,
  DEFAULT_HOST_VERSION,
  isValidSemver,
  isValidSemverRange,
  selectMaxSatisfyingVersion,
} from "@workspace/shared/plugin";
import type {
  AffectedTrustedProject,
  InstallPlanNode,
  InstallPlanPreview,
  InstallRecord,
  PluginHookEvent,
  PluginRollbackBlocker,
  PluginRollbackDependencyCandidate,
  PluginRollbackPreview,
  PluginUpgradeDirection,
  PluginUpgradeNode,
  PluginUpgradePreview,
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
  RollbackRecordSwap,
  UpgradeRecordUpdate,
} from "../install-record.repository";
import { loadPluginDirectory } from "../manifest-loader";
import type { LoadedPluginMcpServer } from "../manifest-loader";
import {
  mapLoadFailureToApiError,
  resolvePluginMcpRuntimeName,
  suggestFreeMcpRuntimeName,
} from "../plugin.service";
import type { PluginOverviewItem, PluginService } from "../plugin.service";
import {
  assertImmutableLockPin,
  verifyDirectoryIntegrity,
} from "../registry/integrity";
import type { RegistryService } from "../registry/registry.service";
import type { ResolvedRegistryItem } from "../registry/types";
import type { PluginRevisionLeaseRegistry } from "../revision-lease";
import {
  constraintToRequestedPin,
  pinSatisfiesConstraint,
  resolveInstallDag,
} from "./dependency-resolver";
import type { PlannedInstallNode } from "./dependency-resolver";
import { computePluginUpgradeDiff } from "./upgrade-diff";

/** Trusted Project manifest range constraint for one external Plugin canonicalId. */
export interface TrustedProjectPluginRange {
  readonly projectId: string;
  readonly projectName: string;
  readonly primaryDir: string;
  readonly canonicalId: string;
  readonly declaredRange?: string;
}

export interface CreatePluginInstallManagerOptions {
  readonly repo: InstallRecordRepository;
  readonly paths: DataPaths;
  readonly registryService: RegistryService;
  readonly pluginService: PluginService;
  readonly revisionLeases?: PluginRevisionLeaseRegistry;
  readonly assignPluginToBots?: (
    installId: string,
    botIds: readonly string[]
  ) => Promise<void>;
  /** Optional host global MCP server names used to flag standalone `runtimeName` collisions in `previewInstall`. */
  readonly listHostMcpNames?: () => Promise<readonly string[]>;
  /** Optional trusted Project `.aify-zero/plugins.json` ranges checked during upgrade preflight. */
  readonly listTrustedProjectRanges?: () => Promise<
    readonly TrustedProjectPluginRange[]
  >;
  /** Optional lookup of stored config and secret keys (used to detect restored deprecated keys). */
  readonly listStoredConfigKeys?: (
    canonicalId: string
  ) => Promise<readonly string[]>;
  readonly currentHostVersion?: string;
}

export interface UpgradePluginInput {
  readonly installId: string;
  readonly pin?: RequestedPin;
}

export interface UpgradePluginResult {
  readonly root: PluginOverviewItem;
  readonly upgraded: readonly PluginOverviewItem[];
  readonly installed: readonly PluginOverviewItem[];
  readonly direction: PluginUpgradeDirection;
  readonly preservedMutedHookKeys: readonly string[];
  readonly scheduledGcRevisions: readonly {
    readonly installId: string;
    readonly revision: string;
    readonly deferred: boolean;
  }[];
}

export interface RollbackPluginInput {
  readonly installId: string;
  readonly includeCoordinatedDependencies?: boolean;
}

export interface RollbackPluginResult {
  readonly root: PluginOverviewItem;
  readonly rolledBack: readonly PluginOverviewItem[];
  readonly restoredDeprecatedConfigKeys: readonly string[];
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

function itemRefFromRecord(record: InstallRecord): RegistryItemRef {
  if (record.source.kind === "local") {
    return {
      directLocalPath: record.source.locator,
      canonicalId: record.canonicalId,
      kind: record.kind === "theme" ? "plugin" : record.kind,
    };
  }
  if (record.source.kind === "git") {
    return {
      directUrl: record.source.locator,
      canonicalId: record.canonicalId,
      kind: record.kind === "theme" ? "plugin" : record.kind,
    };
  }
  return {
    canonicalId: record.canonicalId,
    kind: record.kind === "theme" ? "plugin" : record.kind,
    locator: record.source.locator,
    ...(record.source.registryNamespace === undefined
      ? {}
      : { namespace: record.source.registryNamespace }),
  };
}

function classifyUpgradeDirection(
  currentPin: ResolvedPin,
  targetPin: ResolvedPin
): PluginUpgradeDirection {
  if (
    currentPin.version !== undefined &&
    targetPin.version !== undefined &&
    isValidSemver(currentPin.version) &&
    isValidSemver(targetPin.version)
  ) {
    const cmp = compareSemver(targetPin.version, currentPin.version);
    if (cmp > 0) {
      return "upgrade";
    }
    if (cmp < 0) {
      return "downgrade";
    }
    return "reinstall";
  }
  if (
    currentPin.commitSha !== undefined &&
    targetPin.commitSha !== undefined &&
    currentPin.commitSha === targetPin.commitSha
  ) {
    return "reinstall";
  }
  return "upgrade";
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
  const { repo, paths, registryService, pluginService, revisionLeases } =
    options;
  const currentHostVersion = options.currentHostVersion ?? DEFAULT_HOST_VERSION;

  const loadRecordManifest = (
    record: InstallRecord,
    revision: string = record.activeRevision
  ): Extract<ReturnType<typeof loadPluginDirectory>, { ok: true }> | null => {
    if (revision === record.activeRevision) {
      const snapshot = pluginService.getLoadedSnapshot(record.installId);
      if (snapshot !== null) {
        return {
          ok: true,
          rootPath: snapshot.rootPath,
          kind: record.kind,
          format: record.format,
          manifest: snapshot.manifest,
          skills: snapshot.skills,
          mcpServers: snapshot.mcpServers,
          hooks: snapshot.hooks,
          warnings: snapshot.warnings,
          componentDiagnostics: snapshot.componentDiagnostics,
          watchPaths: snapshot.watchPaths,
        };
      }
    }
    const dirPath =
      record.installMode === "local-link"
        ? record.localPath
        : paths.getPluginRevisionDir(record.installId, revision);
    if (dirPath === null || !existsSync(dirPath)) {
      return null;
    }
    const dataDir = paths.getPluginDataDir(record.installId);
    const standaloneSkillFallbackName =
      record.installMode === "managed-copy" && record.kind === "skill"
        ? record.canonicalId.split("/").at(-1)
        : undefined;
    const loaded = loadPluginDirectory(dirPath, {
      pluginDataDir: dataDir,
      currentHostVersion,
      allowStandaloneSkill:
        record.installMode === "local-link" || record.kind === "skill",
      ...(standaloneSkillFallbackName === undefined
        ? {}
        : { standaloneSkillFallbackName }),
      allowStandaloneMcp: record.kind === "mcp-server",
    });
    return loaded.ok ? loaded : null;
  };

  const stageAndValidateArtifact = async (
    canonicalId: string,
    artifact: ResolvedRegistryItem,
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
    const materialized = await artifact.materialize(stagingDir);
    const finalPin: ResolvedPin = {
      ...artifact.pin,
      ...materialized.pin,
      integrity: materialized.integrity,
    };

    assertImmutableLockPin(canonicalId, finalPin);

    const standaloneSkillFallbackName =
      artifact.kind === "skill" ? artifact.name : undefined;
    const loaded = loadPluginDirectory(stagingDir, {
      pluginDataDir: tempDataDir,
      currentHostVersion,
      allowStandaloneSkill: artifact.kind === "skill",
      ...(standaloneSkillFallbackName === undefined
        ? {}
        : { standaloneSkillFallbackName }),
      allowStandaloneMcp: artifact.kind === "mcp-server",
    });

    if (!loaded.ok) {
      throw mapLoadFailureToApiError(loaded.code, loaded.message, canonicalId);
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

  const stageAndValidateNode = async (
    node: PlannedInstallNode,
    stagingDir: string,
    tempDataDir: string,
    customRuntimeName?: string
  ) =>
    await stageAndValidateArtifact(
      node.canonicalId,
      node.artifact,
      stagingDir,
      tempDataDir,
      customRuntimeName
    );

  interface PlannedUpgradeEntry {
    readonly action: "upgrade" | "install" | "reuse";
    readonly canonicalId: string;
    readonly existingRecord?: InstallRecord;
    readonly artifact?: ResolvedRegistryItem;
    readonly dependencies: readonly string[];
    readonly dependedBy: readonly string[];
  }

  interface StagedUpgradeCandidate {
    readonly entry: PlannedUpgradeEntry;
    readonly installId: string;
    readonly stageDir: string;
    readonly finalPin: ResolvedPin;
    readonly loaded: Extract<
      ReturnType<typeof loadPluginDirectory>,
      { ok: true }
    >;
    readonly nextDisabledComponents: readonly string[];
  }

  /**
   * Plan and stage an atomic upgrade (or explicit versioned downgrade) inside
   * `stageRoot`, computing the security diff, co-staged dependency upgrades,
   * and trusted Project range compatibility checks.
   */
  const prepareUpgradeInStaging = async (
    input: UpgradePluginInput,
    stageRoot: string
  ): Promise<{
    readonly target: InstallRecord;
    readonly allRecords: readonly InstallRecord[];
    readonly direction: PluginUpgradeDirection;
    readonly preview: PluginUpgradePreview;
    readonly stagedNodes: readonly StagedUpgradeCandidate[];
    readonly plannedEntries: readonly PlannedUpgradeEntry[];
    readonly installIdByCanonical: ReadonlyMap<string, string>;
    readonly incompatibleProjects: readonly AffectedTrustedProject[];
  }> => {
    const allRecords = await repo.listAll();
    const byId = new Map(allRecords.map((r) => [r.installId, r]));
    const byCanonical = new Map(allRecords.map((r) => [r.canonicalId, r]));
    const target = byId.get(input.installId);
    if (!target) {
      throw new ApiError("PLUGIN_NOT_FOUND", {
        data: { installId: input.installId },
      });
    }
    if (target.installMode !== "managed-copy") {
      throw new ApiError("PLUGIN_UPGRADE_UNSUPPORTED", {
        data: {
          installId: target.installId,
          reason:
            'Only "managed-copy" Install Records support staged atomic upgrades; reload "local-link" directories directly.',
        },
      });
    }

    const effectivePin: RequestedPin | undefined =
      input.pin !== undefined || target.source.distribution !== undefined
        ? {
            ...(target.source.distribution === undefined
              ? {}
              : { distribution: target.source.distribution }),
            ...input.pin,
          }
        : undefined;

    const rootArtifact = await registryService.resolve(
      itemRefFromRecord(target),
      effectivePin
    );

    const artifactsByCanonical = new Map<string, ResolvedRegistryItem>([
      [target.canonicalId, rootArtifact],
    ]);
    const actionByCanonical = new Map<string, "upgrade" | "install" | "reuse">([
      [target.canonicalId, "upgrade"],
    ]);
    const childrenByCanonical = new Map<string, Set<string>>();
    const parentsByCanonical = new Map<string, Set<string>>();
    const visiting: string[] = [];

    const recordEdge = (parent: string, child: string): void => {
      const children = childrenByCanonical.get(parent) ?? new Set<string>();
      children.add(child);
      childrenByCanonical.set(parent, children);

      const parents = parentsByCanonical.get(child) ?? new Set<string>();
      parents.add(parent);
      parentsByCanonical.set(child, parents);
    };

    const collectExternalDependentConstraints = (
      depRecord: InstallRecord,
      excludedIds: ReadonlySet<string>
    ): { readonly requester: string; readonly constraint: string }[] => {
      const constraints: {
        readonly requester: string;
        readonly constraint: string;
      }[] = [];
      for (const parentId of depRecord.dependents) {
        if (excludedIds.has(parentId)) {
          continue;
        }
        const parentRecord = byId.get(parentId);
        if (!parentRecord) {
          continue;
        }
        const parentLoaded = loadRecordManifest(parentRecord);
        const range =
          parentLoaded?.manifest.registryDependencies?.[depRecord.canonicalId];
        if (range !== undefined) {
          constraints.push({
            requester: parentRecord.canonicalId,
            constraint: range,
          });
        }
      }
      return constraints;
    };

    // Check reverse dependents of the root target before expanding children.
    const rootExternalConstraints = collectExternalDependentConstraints(
      target,
      new Set([target.installId])
    );
    for (const req of rootExternalConstraints) {
      if (!pinSatisfiesConstraint(rootArtifact.pin, req.constraint)) {
        throw new ApiError("PLUGIN_DEPENDENCY_CONFLICT", {
          data: {
            canonicalId: target.canonicalId,
            reason: `Installed Plugin "${req.requester}" requires "${target.canonicalId}" (${req.constraint}), which rejects target "${rootArtifact.pin.version ?? rootArtifact.pin.commitSha ?? "unknown"}".`,
            conflictingPlugins: [req.requester, target.canonicalId],
          },
        });
      }
    }

    const expandDeps = async (canonicalId: string): Promise<void> => {
      const artifact = artifactsByCanonical.get(canonicalId);
      if (!artifact) {
        return;
      }
      visiting.push(canonicalId);
      try {
        for (const [depCanonicalId, rawConstraint] of Object.entries(
          artifact.registryDependencies
        )) {
          const depRequestedPin = constraintToRequestedPin(
            depCanonicalId,
            rawConstraint
          );
          const cycleStart = visiting.indexOf(depCanonicalId);
          if (cycleStart !== -1) {
            throw new ApiError("PLUGIN_DEPENDENCY_CYCLE", {
              data: { cycle: [...visiting.slice(cycleStart), depCanonicalId] },
            });
          }

          recordEdge(canonicalId, depCanonicalId);

          const alreadyStaged = artifactsByCanonical.get(depCanonicalId);
          if (alreadyStaged) {
            if (!pinSatisfiesConstraint(alreadyStaged.pin, rawConstraint)) {
              throw new ApiError("PLUGIN_DEPENDENCY_CONFLICT", {
                data: {
                  canonicalId: depCanonicalId,
                  reason: `"${canonicalId}" requires "${depCanonicalId}" (${rawConstraint}), conflicting with staged "${alreadyStaged.pin.version ?? alreadyStaged.pin.commitSha ?? "unknown"}".`,
                  conflictingPlugins: [canonicalId, depCanonicalId],
                },
              });
            }
            continue;
          }

          const existingDep = byCanonical.get(depCanonicalId);
          if (existingDep) {
            if (pinSatisfiesConstraint(existingDep.pin, rawConstraint)) {
              actionByCanonical.set(depCanonicalId, "reuse");
              continue;
            }
            if (existingDep.installMode !== "managed-copy") {
              throw new ApiError("PLUGIN_DEPENDENCY_CONFLICT", {
                data: {
                  canonicalId: depCanonicalId,
                  reason: `"${canonicalId}" requires "${depCanonicalId}" (${rawConstraint}), but the installed local-link copy cannot be co-upgraded.`,
                  conflictingPlugins: [canonicalId, depCanonicalId],
                },
              });
            }

            // Co-stage dependency upgrade if a version satisfies both the new parent and all existing dependents.
            const upgradedIds = new Set<string>([target.installId]);
            for (const [cid, act] of actionByCanonical.entries()) {
              if (act === "upgrade") {
                const rec = byCanonical.get(cid);
                if (rec) {
                  upgradedIds.add(rec.installId);
                }
              }
            }
            const externalReqs = collectExternalDependentConstraints(
              existingDep,
              upgradedIds
            );
            const allReqs = [
              { requester: canonicalId, constraint: rawConstraint },
              ...externalReqs,
            ];

            let candidate = await registryService.resolve(
              itemRefFromRecord(existingDep),
              {
                ...(existingDep.source.distribution === undefined
                  ? {}
                  : { distribution: existingDep.source.distribution }),
                ...depRequestedPin,
              }
            );

            const satisfiesAll = (pin: ResolvedPin) =>
              allReqs.every((req) =>
                pinSatisfiesConstraint(pin, req.constraint)
              );

            if (!satisfiesAll(candidate.pin)) {
              const available = candidate.availableVersions ?? [];
              const ranges = allReqs.map((r) => r.constraint);
              const shared =
                available.length > 0 && ranges.every(isValidSemverRange)
                  ? selectMaxSatisfyingVersion(available, ranges)
                  : null;
              if (shared === null) {
                throw new ApiError("PLUGIN_DEPENDENCY_CONFLICT", {
                  data: {
                    canonicalId: depCanonicalId,
                    reason: `Cannot co-upgrade "${depCanonicalId}": ${allReqs.map((r) => `${r.requester} requires ${r.constraint}`).join("; ")}.`,
                    conflictingPlugins: [
                      ...new Set(allReqs.map((r) => r.requester)),
                    ],
                  },
                });
              }
              candidate = await registryService.resolve(
                itemRefFromRecord(existingDep),
                {
                  ...(existingDep.source.distribution === undefined
                    ? {}
                    : { distribution: existingDep.source.distribution }),
                  version: shared,
                }
              );
            }

            if (!satisfiesAll(candidate.pin)) {
              throw new ApiError("PLUGIN_DEPENDENCY_CONFLICT", {
                data: {
                  canonicalId: depCanonicalId,
                  reason: `Co-staged "${depCanonicalId}" (${candidate.pin.version ?? candidate.pin.commitSha ?? "unknown"}) does not satisfy all dependents.`,
                  conflictingPlugins: [
                    ...new Set(allReqs.map((r) => r.requester)),
                  ],
                },
              });
            }

            artifactsByCanonical.set(depCanonicalId, candidate);
            actionByCanonical.set(depCanonicalId, "upgrade");
            await expandDeps(depCanonicalId);
            continue;
          }

          // Brand-new dependency introduced by the upgraded manifest.
          const resolvedDep = await registryService.resolve(
            { canonicalId: depCanonicalId },
            depRequestedPin
          );
          if (!pinSatisfiesConstraint(resolvedDep.pin, rawConstraint)) {
            throw new ApiError("PLUGIN_DEPENDENCY_CONFLICT", {
              data: {
                canonicalId: depCanonicalId,
                reason: `Resolved "${depCanonicalId}" (${resolvedDep.pin.version ?? resolvedDep.pin.commitSha ?? "unknown"}) does not satisfy "${rawConstraint}" required by "${canonicalId}".`,
                conflictingPlugins: [canonicalId],
              },
            });
          }
          artifactsByCanonical.set(depCanonicalId, resolvedDep);
          actionByCanonical.set(depCanonicalId, "install");
          await expandDeps(depCanonicalId);
        }
      } finally {
        visiting.pop();
      }
    };

    await expandDeps(target.canonicalId);

    // Post-order topological sort (dependencies first, root last).
    const orderedIds: string[] = [];
    const emitted = new Set<string>();
    const sortStack = new Set<string>();
    const visitOrder = (cid: string): void => {
      if (emitted.has(cid)) {
        return;
      }
      if (sortStack.has(cid)) {
        throw new ApiError("PLUGIN_DEPENDENCY_CYCLE", {
          data: { cycle: [...sortStack, cid] },
        });
      }
      sortStack.add(cid);
      for (const child of childrenByCanonical.get(cid) ?? []) {
        visitOrder(child);
      }
      sortStack.delete(cid);
      emitted.add(cid);
      orderedIds.push(cid);
    };
    visitOrder(target.canonicalId);

    const plannedEntries: PlannedUpgradeEntry[] = orderedIds.map((cid) => {
      const action = actionByCanonical.get(cid) ?? "reuse";
      const existingRecord = byCanonical.get(cid);
      const artifact = artifactsByCanonical.get(cid);
      return {
        action,
        canonicalId: cid,
        ...(existingRecord === undefined ? {} : { existingRecord }),
        ...(artifact === undefined ? {} : { artifact }),
        dependencies: [...(childrenByCanonical.get(cid) ?? [])],
        dependedBy: [...(parentsByCanonical.get(cid) ?? [])],
      };
    });

    const installIdByCanonical = new Map<string, string>();
    for (const entry of plannedEntries) {
      installIdByCanonical.set(
        entry.canonicalId,
        entry.existingRecord?.installId ?? randomUUID()
      );
    }

    // Materialize and statically validate every upgraded and newly installed node in staging.
    const stagedNodes: StagedUpgradeCandidate[] = [];
    const previewNodes: PluginUpgradeNode[] = [];
    const allMcpChanges: PluginUpgradePreview["diff"]["mcpChanges"] = [];
    const allHookChanges: PluginUpgradePreview["diff"]["hookChanges"] = [];
    const allMutedHookChanges: PluginUpgradePreview["diff"]["mutedHookKeyChanges"] =
      [];
    const allDependencyChanges: PluginUpgradePreview["diff"]["dependencyChanges"] =
      [];
    const allConfigChanges: PluginUpgradePreview["diff"]["configChanges"] = [];

    for (const entry of plannedEntries) {
      if (entry.action === "reuse" && entry.existingRecord) {
        const loaded = loadRecordManifest(entry.existingRecord);
        previewNodes.push({
          canonicalId: entry.canonicalId,
          installId: entry.existingRecord.installId,
          name: loaded?.manifest.name ?? entry.canonicalId,
          kind: entry.existingRecord.kind,
          action: "reuse",
          fromPin: entry.existingRecord.pin,
          toPin: entry.existingRecord.pin,
          dependencies: [...entry.dependencies],
        });
        continue;
      }

      const installId = installIdByCanonical.get(entry.canonicalId)!;
      const nodeStageDir = path.join(stageRoot, installId);
      const tempDataDir =
        entry.existingRecord !== undefined
          ? paths.getPluginDataDir(installId)
          : path.join(stageRoot, `data-${installId}`);
      mkdirSync(tempDataDir, { recursive: true });

      const { finalPin, loaded } = await stageAndValidateArtifact(
        entry.canonicalId,
        entry.artifact!,
        nodeStageDir,
        tempDataDir,
        entry.existingRecord?.runtimeName ?? undefined
      );

      let nextDisabledComponents: string[] = [];
      if (entry.action === "upgrade" && entry.existingRecord) {
        const beforeLoaded = loadRecordManifest(entry.existingRecord);
        const storedKeys = new Set(
          await options.listStoredConfigKeys?.(entry.canonicalId)
        );
        const diff = computePluginUpgradeDiff({
          canonicalId: entry.canonicalId,
          record: entry.existingRecord,
          before: beforeLoaded
            ? {
                rootPath: beforeLoaded.rootPath,
                pluginName: beforeLoaded.manifest.name,
                mcpServers: beforeLoaded.mcpServers,
                hooks: beforeLoaded.hooks,
                configSchema: beforeLoaded.manifest.config ?? {},
                registryDependencies:
                  beforeLoaded.manifest.registryDependencies ?? {},
              }
            : null,
          after: {
            rootPath: loaded.rootPath,
            pluginName: loaded.manifest.name,
            kind: loaded.kind,
            mcpServers: loaded.mcpServers,
            hooks: loaded.hooks,
            configSchema: loaded.manifest.config ?? {},
            registryDependencies: loaded.manifest.registryDependencies ?? {},
          },
          storedConfigKeys: storedKeys,
        });
        ({ nextDisabledComponents } = diff);
        allMcpChanges.push(...diff.mcpChanges);
        allHookChanges.push(...diff.hookChanges);
        allMutedHookChanges.push(...diff.mutedHookKeyChanges);
        allDependencyChanges.push(...diff.dependencyChanges);
        allConfigChanges.push(...diff.configChanges);
      } else if (entry.action === "install") {
        // Record new dependency capabilities in the security diff too.
        const diff = computePluginUpgradeDiff({
          canonicalId: entry.canonicalId,
          record: {
            kind: loaded.kind,
            runtimeName: null,
            disabledComponents: [],
          },
          before: null,
          after: {
            rootPath: loaded.rootPath,
            pluginName: loaded.manifest.name,
            kind: loaded.kind,
            mcpServers: loaded.mcpServers,
            hooks: loaded.hooks,
            configSchema: loaded.manifest.config ?? {},
            registryDependencies: loaded.manifest.registryDependencies ?? {},
          },
          storedConfigKeys: new Set(),
        });
        allMcpChanges.push(...diff.mcpChanges);
        allHookChanges.push(...diff.hookChanges);
        allConfigChanges.push(...diff.configChanges);
      }

      stagedNodes.push({
        entry,
        installId,
        stageDir: nodeStageDir,
        finalPin,
        loaded,
        nextDisabledComponents,
      });

      previewNodes.push({
        canonicalId: entry.canonicalId,
        ...(entry.existingRecord === undefined
          ? {}
          : { installId: entry.existingRecord.installId }),
        name: loaded.manifest.name,
        kind: loaded.kind,
        action: entry.action,
        ...(entry.existingRecord === undefined
          ? {}
          : { fromPin: entry.existingRecord.pin }),
        toPin: finalPin,
        dependencies: [...entry.dependencies],
      });
    }

    // Check every trusted Project's declared version range for upgraded canonicalIds.
    const stagedPinByCanonical = new Map(
      stagedNodes
        .filter((node) => node.entry.action === "upgrade")
        .map((node) => [node.entry.canonicalId, node.finalPin])
    );
    const trustedRanges = (await options.listTrustedProjectRanges?.()) ?? [];
    const affectedTrustedProjects: AffectedTrustedProject[] = [];
    const blockers: string[] = [];

    for (const ref of trustedRanges) {
      const nextPin = stagedPinByCanonical.get(ref.canonicalId);
      if (nextPin === undefined) {
        continue;
      }
      const compatible =
        ref.declaredRange === undefined
          ? true
          : pinSatisfiesConstraint(nextPin, ref.declaredRange);
      const reason = compatible
        ? undefined
        : `Trusted Project "${ref.projectName}" restricts "${ref.canonicalId}" to "${ref.declaredRange}", incompatible with "${nextPin.version ?? nextPin.commitSha ?? "unknown"}".`;
      affectedTrustedProjects.push({
        projectId: ref.projectId,
        projectName: ref.projectName,
        primaryDir: ref.primaryDir,
        canonicalId: ref.canonicalId,
        ...(ref.declaredRange === undefined
          ? {}
          : { declaredRange: ref.declaredRange }),
        compatible,
        ...(reason === undefined ? {} : { reason }),
      });
      if (reason !== undefined) {
        blockers.push(reason);
      }
    }

    const rootStaged = stagedNodes.find(
      (node) => node.entry.canonicalId === target.canonicalId
    )!;
    const direction = classifyUpgradeDirection(target.pin, rootStaged.finalPin);
    const incompatibleProjects = affectedTrustedProjects.filter(
      (p) => !p.compatible
    );

    const preview: PluginUpgradePreview = {
      rootInstallId: target.installId,
      rootCanonicalId: target.canonicalId,
      direction,
      canProceed: blockers.length === 0,
      blockers,
      nodes: previewNodes,
      diff: {
        mcpChanges: allMcpChanges,
        hookChanges: allHookChanges,
        mutedHookKeyChanges: allMutedHookChanges,
        dependencyChanges: allDependencyChanges,
        configChanges: allConfigChanges,
      },
      affectedTrustedProjects,
    };

    return {
      target,
      allRecords,
      direction,
      preview,
      stagedNodes,
      plannedEntries,
      installIdByCanonical,
      incompatibleProjects,
    };
  };

  /**
   * Evaluate offline two-slot rollback readiness, integrity of `previousRevision`,
   * bidirectional dependency constraints, coordinated rollback candidates, and
   * deprecated config keys that will restore automatically.
   */
  const inspectRollbackPlan = async (installId: string) => {
    const allRecords = await repo.listAll();
    const byId = new Map(allRecords.map((r) => [r.installId, r]));
    const byCanonical = new Map(allRecords.map((r) => [r.canonicalId, r]));
    const target = byId.get(installId);
    if (!target) {
      throw new ApiError("PLUGIN_NOT_FOUND", { data: { installId } });
    }
    if (target.installMode !== "managed-copy") {
      throw new ApiError("PLUGIN_UPGRADE_UNSUPPORTED", {
        data: {
          installId: target.installId,
          reason:
            'Only "managed-copy" Install Records support two-slot offline rollback.',
        },
      });
    }

    const blockers: PluginRollbackBlocker[] = [];
    const coordinated: {
      readonly record: InstallRecord;
      readonly loaded: Extract<
        ReturnType<typeof loadPluginDirectory>,
        { ok: true }
      >;
      readonly previousPin: ResolvedPin;
      readonly previousRevision: string;
    }[] = [];

    if (target.previousRevision === null || !target.previousPin) {
      blockers.push({
        reason: "No previous healthy Install Revision is stored on disk.",
        blockingPlugins: [],
      });
      const preview: PluginRollbackPreview = {
        installId: target.installId,
        canonicalId: target.canonicalId,
        canRollback: false,
        currentPin: target.pin,
        targetPin: null,
        activeRevision: target.activeRevision,
        previousRevision: null,
        coordinatedDependencies: [],
        blockers,
        restoredDeprecatedConfigKeys: [],
      };
      return {
        allRecords,
        target,
        targetLoaded: null,
        coordinated,
        preview,
      };
    }

    const verifyPreviousSlot = (
      record: InstallRecord
    ):
      | {
          readonly ok: true;
          readonly revision: string;
          readonly pin: ResolvedPin;
          readonly loaded: Extract<
            ReturnType<typeof loadPluginDirectory>,
            { ok: true }
          >;
        }
      | { readonly ok: false; readonly reason: string } => {
      if (record.previousRevision === null || !record.previousPin) {
        return {
          ok: false,
          reason: `No previous revision slot exists for "${record.canonicalId}".`,
        };
      }
      const prevDir = paths.getPluginRevisionDir(
        record.installId,
        record.previousRevision
      );
      if (!existsSync(prevDir)) {
        return {
          ok: false,
          reason: `Previous revision directory "${record.previousRevision}" for "${record.canonicalId}" is missing on disk.`,
        };
      }
      if (!record.previousPin.integrity) {
        return {
          ok: false,
          reason: `Previous revision pin for "${record.canonicalId}" is missing an integrity digest.`,
        };
      }
      try {
        verifyDirectoryIntegrity(
          record.canonicalId,
          prevDir,
          record.previousPin.integrity
        );
      } catch (error) {
        return {
          ok: false,
          reason:
            error instanceof Error
              ? error.message
              : `Previous revision integrity check failed for "${record.canonicalId}".`,
        };
      }
      const loaded = loadRecordManifest(record, record.previousRevision);
      if (!loaded) {
        return {
          ok: false,
          reason: `Previous revision "${record.previousRevision}" for "${record.canonicalId}" failed manifest validation.`,
        };
      }
      return {
        ok: true,
        revision: record.previousRevision,
        pin: record.previousPin,
        loaded,
      };
    };

    const prevSlot = verifyPreviousSlot(target);
    if (!prevSlot.ok) {
      blockers.push({
        reason: prevSlot.reason,
        blockingPlugins: [],
      });
      const preview: PluginRollbackPreview = {
        installId: target.installId,
        canonicalId: target.canonicalId,
        canRollback: false,
        currentPin: target.pin,
        targetPin: target.previousPin,
        activeRevision: target.activeRevision,
        previousRevision: target.previousRevision,
        coordinatedDependencies: [],
        blockers,
        restoredDeprecatedConfigKeys: [],
      };
      return {
        allRecords,
        target,
        targetLoaded: null,
        coordinated,
        preview,
      };
    }

    // 1. Reverse dependent check: ensure existing dependents still accept `target.previousPin`.
    for (const parentId of target.dependents) {
      const parentRecord = byId.get(parentId);
      if (!parentRecord) {
        continue;
      }
      const parentLoaded = loadRecordManifest(parentRecord);
      const range =
        parentLoaded?.manifest.registryDependencies?.[target.canonicalId];
      if (range !== undefined && !pinSatisfiesConstraint(prevSlot.pin, range)) {
        blockers.push({
          reason: `"${parentRecord.canonicalId}" requires "${target.canonicalId}" (${range}), which blocks rolling back to "${prevSlot.pin.version ?? prevSlot.pin.commitSha ?? "previous"}".`,
          blockingPlugins: [parentRecord.canonicalId],
        });
      }
    }

    // 2. Forward dependency check (transitive multi-hop): ensure `previousRevision`'s
    //    dependencies (and any co-rolled-back dependency's own dependencies) are compatible
    //    or eligible for coordinated offline rollback.
    const coordinatedById = new Map<
      string,
      {
        readonly record: InstallRecord;
        readonly loaded: Extract<
          ReturnType<typeof loadPluginDirectory>,
          { ok: true }
        >;
        readonly previousPin: ResolvedPin;
        readonly previousRevision: string;
      }
    >();
    const rollbackSetIds = new Set<string>([target.installId]);
    const queue: {
      readonly parentRecord: InstallRecord;
      readonly parentLoaded: Extract<
        ReturnType<typeof loadPluginDirectory>,
        { ok: true }
      >;
    }[] = [{ parentRecord: target, parentLoaded: prevSlot.loaded }];

    while (queue.length > 0) {
      const { parentRecord, parentLoaded } = queue.shift()!;
      const prevDeps = parentLoaded.manifest.registryDependencies ?? {};
      for (const [depCanonicalId, rawConstraint] of Object.entries(prevDeps)) {
        const depRecord = byCanonical.get(depCanonicalId);
        if (!depRecord) {
          blockers.push({
            reason: `Previous revision of "${parentRecord.canonicalId}" requires "${depCanonicalId}" (${rawConstraint}), which is not currently installed.`,
            blockingPlugins: [depCanonicalId],
          });
          continue;
        }

        const alreadyCoordinated = coordinatedById.get(depRecord.installId);
        if (alreadyCoordinated) {
          if (
            !pinSatisfiesConstraint(
              alreadyCoordinated.previousPin,
              rawConstraint
            )
          ) {
            blockers.push({
              reason: `Previous revision of "${parentRecord.canonicalId}" requires "${depCanonicalId}" (${rawConstraint}), conflicting with coordinated rollback target "${alreadyCoordinated.previousPin.version ?? alreadyCoordinated.previousPin.commitSha ?? "unknown"}".`,
              blockingPlugins: [parentRecord.canonicalId, depCanonicalId],
            });
          }
          continue;
        }

        if (pinSatisfiesConstraint(depRecord.pin, rawConstraint)) {
          continue;
        }

        const depPrevSlot = verifyPreviousSlot(depRecord);
        if (
          !depPrevSlot.ok ||
          !pinSatisfiesConstraint(depPrevSlot.pin, rawConstraint)
        ) {
          blockers.push({
            reason: `Previous revision of "${parentRecord.canonicalId}" requires "${depCanonicalId}" (${rawConstraint}), but installed version "${depRecord.pin.version ?? depRecord.pin.commitSha ?? "unknown"}" is incompatible and no matching previous slot exists.`,
            blockingPlugins: [depCanonicalId],
          });
          continue;
        }

        rollbackSetIds.add(depRecord.installId);
        const item = {
          record: depRecord,
          loaded: depPrevSlot.loaded,
          previousPin: depPrevSlot.pin,
          previousRevision: depPrevSlot.revision,
        };
        coordinatedById.set(depRecord.installId, item);
        coordinated.push(item);
        queue.push({
          parentRecord: depRecord,
          parentLoaded: depPrevSlot.loaded,
        });
      }
    }

    // Verify no external plugin outside `rollbackSetIds` pins a coordinated dependency to its newer version.
    for (const item of coordinated) {
      const pinningPlugins: string[] = [];
      for (const otherParentId of item.record.dependents) {
        if (rollbackSetIds.has(otherParentId)) {
          continue;
        }
        const otherParent = byId.get(otherParentId);
        if (!otherParent) {
          continue;
        }
        const otherLoaded = loadRecordManifest(otherParent);
        const otherRange =
          otherLoaded?.manifest.registryDependencies?.[item.record.canonicalId];
        if (
          otherRange !== undefined &&
          !pinSatisfiesConstraint(item.previousPin, otherRange)
        ) {
          pinningPlugins.push(otherParent.canonicalId);
        }
      }

      if (pinningPlugins.length > 0) {
        blockers.push({
          reason: `Cannot roll back dependency "${item.record.canonicalId}" alongside "${target.canonicalId}" because ${pinningPlugins.map((p) => `"${p}"`).join(", ")} requires the newer version.`,
          blockingPlugins: pinningPlugins,
        });
      }
    }

    // 3. Identify deprecated stored config/secret keys restored by the previous manifest.
    const currentLoaded = loadRecordManifest(target);
    const currentSchemaKeys = new Set(
      Object.keys(currentLoaded?.manifest.config ?? {})
    );
    const prevSchemaKeys = new Set(
      Object.keys(prevSlot.loaded.manifest.config ?? {})
    );
    const storedKeys =
      (await options.listStoredConfigKeys?.(target.canonicalId)) ?? [];
    const restoredDeprecatedConfigKeys = storedKeys.filter(
      (key) => prevSchemaKeys.has(key) && !currentSchemaKeys.has(key)
    );

    const coordinatedDependencies: PluginRollbackDependencyCandidate[] =
      coordinated.map((item) => ({
        installId: item.record.installId,
        canonicalId: item.record.canonicalId,
        currentPin: item.record.pin,
        targetPin: item.previousPin,
        previousRevision: item.previousRevision,
      }));

    const preview: PluginRollbackPreview = {
      installId: target.installId,
      canonicalId: target.canonicalId,
      canRollback: blockers.length === 0,
      currentPin: target.pin,
      targetPin: prevSlot.pin,
      activeRevision: target.activeRevision,
      previousRevision: prevSlot.revision,
      coordinatedDependencies,
      blockers,
      restoredDeprecatedConfigKeys,
    };

    return {
      allRecords,
      target,
      targetLoaded: prevSlot.loaded,
      coordinated,
      preview,
    };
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
            if (revisionLeases !== undefined) {
              revisionLeases.scheduleInstallCleanup(deletedId, installDir);
            } else if (existsSync(installDir)) {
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

    /** Stage a candidate upgrade/downgrade in isolation and return its security diff preview. */
    async previewUpgrade(
      input: UpgradePluginInput
    ): Promise<PluginUpgradePreview> {
      const previewRoot = path.join(
        paths.getPluginStagingRootDir(),
        `upgrade-preview-${randomUUID()}`
      );
      mkdirSync(previewRoot, { recursive: true });
      try {
        const prepared = await prepareUpgradeInStaging(input, previewRoot);
        return prepared.preview;
      } finally {
        if (existsSync(previewRoot)) {
          rmSync(previewRoot, { recursive: true, force: true });
        }
      }
    },

    /**
     * Atomically upgrade (or explicitly downgrade) a `managed-copy` Install Record
     * together with any co-staged dependencies in one SQLite transaction, scheduling
     * lease-safe lazy GC for displaced revisions (ADR 0089 §6.5).
     */
    async upgrade(input: UpgradePluginInput): Promise<UpgradePluginResult> {
      return await pluginService.runSerialized(async () => {
        const txStageRoot = path.join(
          paths.getPluginStagingRootDir(),
          `upgrade-tx-${randomUUID()}`
        );
        mkdirSync(txStageRoot, { recursive: true });

        const createdRevisionDirs: string[] = [];
        const createdInstallDirs: string[] = [];
        const createdDataDirs: string[] = [];
        let dbCommitted = false;

        try {
          const prepared = await prepareUpgradeInStaging(input, txStageRoot);
          if (prepared.incompatibleProjects.length > 0) {
            throw new ApiError("PLUGIN_PROJECT_RANGE_CONFLICT", {
              data: {
                canonicalId: prepared.target.canonicalId,
                projects: prepared.incompatibleProjects.map((p) => ({
                  projectId: p.projectId,
                  projectName: p.projectName,
                  ...(p.declaredRange === undefined
                    ? {}
                    : { declaredRange: p.declaredRange }),
                })),
              },
            });
          }

          const upgrades: UpgradeRecordUpdate[] = [];
          const inserts: CreateInstallRecordInput[] = [];
          const evictedRevisions: {
            readonly installId: string;
            readonly revision: string;
            readonly dirPath: string;
          }[] = [];

          for (const node of prepared.stagedNodes) {
            const baseRevKey = makeRevisionKey(node.finalPin.integrity!);
            const installDir = paths.getPluginInstallDir(node.installId);
            const installDirExisted = existsSync(installDir);
            mkdirSync(installDir, { recursive: true });
            if (!installDirExisted) {
              createdInstallDirs.push(installDir);
            }

            const existing = node.entry.existingRecord;
            let finalRevision = baseRevKey;
            const candidateRevDir = paths.getPluginRevisionDir(
              node.installId,
              finalRevision
            );

            const isIntactOnDisk = (dir: string, expectedIntegrity: string) => {
              if (!existsSync(dir)) {
                return false;
              }
              try {
                verifyDirectoryIntegrity(
                  node.entry.canonicalId,
                  dir,
                  expectedIntegrity
                );
                return true;
              } catch {
                return false;
              }
            };

            if (
              existing !== undefined &&
              (finalRevision === existing.activeRevision ||
                finalRevision === existing.previousRevision) &&
              isIntactOnDisk(candidateRevDir, node.finalPin.integrity!)
            ) {
              // Target revision already exists intact on disk; reuse it directly.
            } else {
              if (existsSync(candidateRevDir)) {
                if (
                  revisionLeases !== undefined &&
                  revisionLeases.activeLeaseCount(
                    node.installId,
                    finalRevision
                  ) > 0
                ) {
                  finalRevision = `${baseRevKey}-${randomUUID().slice(0, 6)}`;
                } else {
                  rmSync(candidateRevDir, { recursive: true, force: true });
                }
              }
              const targetRevDir = paths.getPluginRevisionDir(
                node.installId,
                finalRevision
              );
              renameSync(node.stageDir, targetRevDir);
              createdRevisionDirs.push(targetRevDir);
            }

            const dataDir = paths.getPluginDataDir(node.installId);
            const dataDirExisted = existsSync(dataDir);
            paths.ensurePluginDataDir(node.installId);
            if (!dataDirExisted) {
              createdDataDirs.push(dataDir);
            }

            if (node.entry.action === "upgrade" && existing !== undefined) {
              const isSameRevision = finalRevision === existing.activeRevision;
              // Never demote a quarantined/broken activeRevision into the healthy previous slot.
              const preserveHealthyPrevious =
                isSameRevision || existing.status !== "active";
              const nextPreviousRevision = preserveHealthyPrevious
                ? existing.previousRevision
                : existing.activeRevision;
              const nextPreviousPin = preserveHealthyPrevious
                ? (existing.previousPin ?? null)
                : existing.pin;
              const nextPreviousSource = preserveHealthyPrevious
                ? (existing.previousSource ?? null)
                : existing.source;

              if (
                existing.previousRevision !== null &&
                existing.previousRevision !== finalRevision &&
                existing.previousRevision !== nextPreviousRevision
              ) {
                evictedRevisions.push({
                  installId: existing.installId,
                  revision: existing.previousRevision,
                  dirPath: paths.getPluginRevisionDir(
                    existing.installId,
                    existing.previousRevision
                  ),
                });
              }
              if (
                !isSameRevision &&
                existing.activeRevision !== nextPreviousRevision
              ) {
                evictedRevisions.push({
                  installId: existing.installId,
                  revision: existing.activeRevision,
                  dirPath: paths.getPluginRevisionDir(
                    existing.installId,
                    existing.activeRevision
                  ),
                });
              }

              upgrades.push({
                installId: existing.installId,
                kind: node.loaded.kind,
                format: node.loaded.format,
                source: node.entry.artifact!.source,
                previousSource: nextPreviousSource,
                pin: node.finalPin,
                previousPin: nextPreviousPin,
                activeRevision: finalRevision,
                previousRevision: nextPreviousRevision,
                disabledComponents: node.nextDisabledComponents,
                status: "active",
                errorSummary: null,
              });
            } else {
              const depInstallIds = node.entry.dependedBy.map(
                (parentCanonical) =>
                  prepared.installIdByCanonical.get(parentCanonical)!
              );
              inserts.push({
                installId: node.installId,
                canonicalId: node.entry.canonicalId,
                kind: node.loaded.kind,
                format: node.loaded.format,
                source: node.entry.artifact!.source,
                previousSource: null,
                pin: node.finalPin,
                previousPin: null,
                activeRevision: finalRevision,
                previousRevision: null,
                installMode: "managed-copy",
                localPath: null,
                runtimeName: null,
                enabled: true,
                defaultForAllBots: true,
                disabledComponents: [],
                installedBy: "dependency",
                dependents: depInstallIds,
                status: "active",
                errorSummary: null,
              });
            }
          }

          // Reconcile `dependents` for dependencies added or dropped by upgraded parents.
          const dependentsByInstallId = new Map<string, Set<string>>();
          for (const rec of prepared.allRecords) {
            dependentsByInstallId.set(rec.installId, new Set(rec.dependents));
          }

          const upgradedCanonicalIds = new Set(
            prepared.stagedNodes
              .filter((n) => n.entry.action === "upgrade")
              .map((n) => n.entry.canonicalId)
          );
          const upgradedInstallIds = new Set(
            prepared.stagedNodes
              .filter((n) => n.entry.action === "upgrade")
              .map((n) => n.installId)
          );

          // Remove old dependent links authored by upgraded parents, then re-add new ones.
          for (const [depId, set] of dependentsByInstallId.entries()) {
            for (const upId of upgradedInstallIds) {
              if (depId !== upId) {
                set.delete(upId);
              }
            }
          }
          for (const entry of prepared.plannedEntries) {
            if (entry.action === "install") {
              continue;
            }
            const targetDepId = prepared.installIdByCanonical.get(
              entry.canonicalId
            );
            if (!targetDepId) {
              continue;
            }
            const set = dependentsByInstallId.get(targetDepId);
            if (!set) {
              continue;
            }
            for (const parentCanonical of entry.dependedBy) {
              if (
                upgradedCanonicalIds.has(parentCanonical) ||
                !prepared.allRecords.some(
                  (r) => r.canonicalId === parentCanonical
                )
              ) {
                const parentId =
                  prepared.installIdByCanonical.get(parentCanonical);
                if (parentId) {
                  set.add(parentId);
                }
              }
            }
          }

          const dependentUpdates: {
            readonly installId: string;
            readonly dependents: readonly string[];
          }[] = [];
          for (const rec of prepared.allRecords) {
            const nextSet = dependentsByInstallId.get(rec.installId);
            if (!nextSet) {
              continue;
            }
            const nextList = [...nextSet].toSorted();
            const prevList = [...rec.dependents].toSorted();
            if (JSON.stringify(nextList) !== JSON.stringify(prevList)) {
              dependentUpdates.push({
                installId: rec.installId,
                dependents: nextList,
              });
            }
          }

          await repo.commitUpgradeBatch({
            upgrades,
            inserts,
            dependentUpdates,
          });
          dbCommitted = true;

          const upgradedOverviews: PluginOverviewItem[] = [];
          const installedOverviews: PluginOverviewItem[] = [];
          for (const up of upgrades) {
            const overview = await pluginService.reloadUnlocked(up.installId);
            if (overview) {
              upgradedOverviews.push(overview);
            }
          }
          for (const ins of inserts) {
            if (ins.installId) {
              const overview = await pluginService.reloadUnlocked(
                ins.installId
              );
              if (overview) {
                installedOverviews.push(overview);
              }
            }
          }
          if (dependentUpdates.length > 0) {
            await pluginService.refreshRecordsUnlocked(
              dependentUpdates.map((u) => u.installId)
            );
          }

          const scheduledGcRevisions: UpgradePluginResult["scheduledGcRevisions"][number][] =
            [];
          for (const evicted of evictedRevisions) {
            if (revisionLeases !== undefined) {
              const res = revisionLeases.scheduleRevisionCleanup({
                installId: evicted.installId,
                revision: evicted.revision,
                dirPath: evicted.dirPath,
                isRetained: () =>
                  pluginService.isRevisionRetained(
                    evicted.installId,
                    evicted.revision
                  ),
              });
              scheduledGcRevisions.push({
                installId: evicted.installId,
                revision: evicted.revision,
                deferred: res.deferred,
              });
            } else if (existsSync(evicted.dirPath)) {
              rmSync(evicted.dirPath, { recursive: true, force: true });
              scheduledGcRevisions.push({
                installId: evicted.installId,
                revision: evicted.revision,
                deferred: false,
              });
            }
          }

          const root =
            upgradedOverviews.find(
              (o) => o.record.installId === prepared.target.installId
            ) ?? (await pluginService.get(prepared.target.installId));
          const preservedMutedHookKeys =
            prepared.preview.diff.mutedHookKeyChanges
              .filter(
                (item): item is typeof item & { nextHookKey: string } =>
                  item.keptMutedByDefault && item.nextHookKey !== null
              )
              .map((item) => item.nextHookKey);

          return {
            root,
            upgraded: upgradedOverviews,
            installed: installedOverviews,
            direction: prepared.direction,
            preservedMutedHookKeys,
            scheduledGcRevisions,
          };
        } catch (error) {
          if (!dbCommitted) {
            for (const dir of createdRevisionDirs) {
              if (existsSync(dir)) {
                rmSync(dir, { recursive: true, force: true });
              }
            }
            for (const dir of createdInstallDirs) {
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

    /** Offline inspection of two-slot rollback readiness, blockers, and coordinated dependency candidates. */
    async previewRollback(installId: string): Promise<PluginRollbackPreview> {
      const inspected = await inspectRollbackPlan(installId);
      return inspected.preview;
    },

    /**
     * Atomically swap `activeRevision <-> previousRevision` offline in one SQLite
     * transaction, optionally coordinating compatible dependency rollbacks (ADR 0089 §6.5).
     */
    async rollback(input: RollbackPluginInput): Promise<RollbackPluginResult> {
      return await pluginService.runSerialized(async () => {
        const inspected = await inspectRollbackPlan(input.installId);
        const { allRecords, target, targetLoaded, coordinated, preview } =
          inspected;

        if (!target.previousRevision || !target.previousPin || !targetLoaded) {
          throw new ApiError("PLUGIN_ROLLBACK_UNAVAILABLE", {
            data: {
              installId: target.installId,
              reason:
                preview.blockers[0]?.reason ??
                "No healthy previous revision slot is available on disk.",
            },
          });
        }

        if (preview.blockers.length > 0) {
          throw new ApiError("PLUGIN_ROLLBACK_BLOCKED", {
            data: {
              installId: target.installId,
              blockingPlugins: [
                ...new Set(preview.blockers.flatMap((b) => b.blockingPlugins)),
              ],
              reason: preview.blockers.map((b) => b.reason).join(" "),
            },
          });
        }

        if (
          coordinated.length > 0 &&
          input.includeCoordinatedDependencies === false
        ) {
          throw new ApiError("PLUGIN_ROLLBACK_BLOCKED", {
            data: {
              installId: target.installId,
              blockingPlugins: coordinated.map((c) => c.record.canonicalId),
              reason: `Coordinated rollback is required for dependencies: ${coordinated.map((c) => c.record.canonicalId).join(", ")}.`,
            },
          });
        }

        const swaps: RollbackRecordSwap[] = [
          {
            installId: target.installId,
            kind: targetLoaded.kind,
            format: targetLoaded.format,
            source: target.previousSource ?? target.source,
            previousSource: target.source,
            pin: target.previousPin,
            previousPin: target.pin,
            activeRevision: target.previousRevision,
            previousRevision: target.activeRevision,
            status: "active",
            errorSummary: null,
          },
          ...coordinated.map((dep) => ({
            installId: dep.record.installId,
            kind: dep.loaded.kind,
            format: dep.loaded.format,
            source: dep.record.previousSource ?? dep.record.source,
            previousSource: dep.record.source,
            pin: dep.previousPin,
            previousPin: dep.record.pin,
            activeRevision: dep.previousRevision,
            previousRevision: dep.record.activeRevision,
            status: "active" as const,
            errorSummary: null,
          })),
        ];

        // Reconcile `dependents` for dependencies added or dropped between revisions across all swapped plugins.
        const byCanonical = new Map(
          allRecords.map((rec) => [rec.canonicalId, rec])
        );
        const dependentsByInstallId = new Map<string, Set<string>>(
          allRecords.map((rec) => [rec.installId, new Set(rec.dependents)])
        );
        const swappedEntries = [
          { installId: target.installId, loaded: targetLoaded },
          ...coordinated.map((dep) => ({
            installId: dep.record.installId,
            loaded: dep.loaded,
          })),
        ];
        const swappedIds = new Set(
          swappedEntries.map((entry) => entry.installId)
        );
        for (const [depId, set] of dependentsByInstallId.entries()) {
          for (const swappedId of swappedIds) {
            if (depId !== swappedId) {
              set.delete(swappedId);
            }
          }
        }
        for (const swapped of swappedEntries) {
          for (const depCanonicalId of Object.keys(
            swapped.loaded.manifest.registryDependencies ?? {}
          )) {
            const depRecord = byCanonical.get(depCanonicalId);
            if (depRecord) {
              dependentsByInstallId
                .get(depRecord.installId)
                ?.add(swapped.installId);
            }
          }
        }
        const dependentUpdates: {
          readonly installId: string;
          readonly dependents: readonly string[];
        }[] = [];
        for (const rec of allRecords) {
          const nextSet = dependentsByInstallId.get(rec.installId);
          if (!nextSet) {
            continue;
          }
          const nextList = [...nextSet].toSorted();
          const prevList = [...rec.dependents].toSorted();
          if (JSON.stringify(nextList) !== JSON.stringify(prevList)) {
            dependentUpdates.push({
              installId: rec.installId,
              dependents: nextList,
            });
          }
        }

        await repo.commitRollbackBatch({ swaps, dependentUpdates });

        const rolledBack: PluginOverviewItem[] = [];
        for (const swap of swaps) {
          const overview = await pluginService.reloadUnlocked(swap.installId);
          if (overview) {
            rolledBack.push(overview);
          }
        }
        if (dependentUpdates.length > 0) {
          await pluginService.refreshRecordsUnlocked(
            dependentUpdates.map((u) => u.installId)
          );
        }

        const root =
          rolledBack.find((o) => o.record.installId === target.installId) ??
          (await pluginService.get(target.installId));

        return {
          root,
          rolledBack,
          restoredDeprecatedConfigKeys: preview.restoredDeprecatedConfigKeys,
        };
      });
    },

    /**
     * Re-fetch a quarantined or corrupted `managed-copy` Install Record using its
     * exact original `pin`, verify `integrity` matches, and restore `status: "active"` (ADR 0089 §6.6).
     */
    async repairFromPin(installId: string): Promise<PluginOverviewItem> {
      return await pluginService.runSerialized(async () => {
        const record = await repo.findById(installId);
        if (!record) {
          throw new ApiError("PLUGIN_NOT_FOUND", { data: { installId } });
        }
        if (record.installMode !== "managed-copy") {
          throw new ApiError("PLUGIN_UPGRADE_UNSUPPORTED", {
            data: {
              installId: record.installId,
              reason:
                'Only "managed-copy" Install Records can be repaired by re-fetching their original pin.',
            },
          });
        }

        const requestedPin: RequestedPin = {
          ...(record.pin.version === undefined
            ? {}
            : { version: record.pin.version }),
          ...(record.pin.commitSha === undefined
            ? {}
            : { commitSha: record.pin.commitSha }),
          ...(record.source.distribution === undefined
            ? {}
            : { distribution: record.source.distribution }),
        };
        const resolved = await registryService.resolve(
          itemRefFromRecord(record),
          requestedPin
        );

        const stageRoot = path.join(
          paths.getPluginStagingRootDir(),
          `repair-${randomUUID()}`
        );
        const stageDir = path.join(stageRoot, record.installId);
        mkdirSync(stageRoot, { recursive: true });

        try {
          const dataDir = paths.getPluginDataDir(record.installId);
          paths.ensurePluginDataDir(record.installId);
          const { finalPin, loaded } = await stageAndValidateArtifact(
            record.canonicalId,
            resolved,
            stageDir,
            dataDir,
            record.runtimeName ?? undefined
          );

          if (
            record.pin.integrity !== undefined &&
            finalPin.integrity !== record.pin.integrity
          ) {
            throw new ApiError("PLUGIN_INTEGRITY_MISMATCH", {
              data: {
                canonicalId: record.canonicalId,
                expected: record.pin.integrity,
                actual: finalPin.integrity ?? "unknown",
              },
            });
          }

          const installDir = paths.getPluginInstallDir(record.installId);
          mkdirSync(installDir, { recursive: true });

          const hasLeases =
            revisionLeases !== undefined &&
            revisionLeases.activeLeaseCount(
              record.installId,
              record.activeRevision
            ) > 0;

          if (!hasLeases) {
            const targetDir = paths.getPluginRevisionDir(
              record.installId,
              record.activeRevision
            );
            const backupDir = `${targetDir}.corrupt-${randomUUID().slice(0, 6)}`;
            const hadTarget = existsSync(targetDir);
            if (hadTarget) {
              renameSync(targetDir, backupDir);
            }
            try {
              renameSync(stageDir, targetDir);
              if (hadTarget && existsSync(backupDir)) {
                rmSync(backupDir, { recursive: true, force: true });
              }
            } catch (error) {
              if (
                hadTarget &&
                existsSync(backupDir) &&
                !existsSync(targetDir)
              ) {
                renameSync(backupDir, targetDir);
              }
              throw error;
            }
            await repo.update(record.installId, {
              kind: loaded.kind,
              format: loaded.format,
              status: "active",
              errorSummary: null,
            });
          } else {
            const repairedRevision = `${makeRevisionKey(finalPin.integrity!)}-${randomUUID().slice(0, 6)}`;
            const repairedDir = paths.getPluginRevisionDir(
              record.installId,
              repairedRevision
            );
            const oldRevision = record.activeRevision;
            const oldDir = paths.getPluginRevisionDir(
              record.installId,
              oldRevision
            );
            const previous = record.previousRevision;
            const previousDir =
              previous === null
                ? null
                : paths.getPluginRevisionDir(record.installId, previous);
            const previousLeased =
              previous !== null &&
              revisionLeases.activeLeaseCount(record.installId, previous) > 0;
            let previousRevisionAfter = record.previousRevision;
            let previousPinAfter = record.previousPin;
            let previousSourceAfter = record.previousSource;
            const previousOriginalDir = previousDir;
            const priorSource = record.previousSource;
            const priorPin = record.previousPin;
            const otherRevisionLeasesClear = pluginService
              .listAllRecords()
              .filter((item) => item.record.installId !== record.installId)
              .every(
                ({ record: item }) =>
                  revisionLeases.activeLeaseCount(item.installId) === 0
              );
            const replacementAvailable =
              otherRevisionLeasesClear &&
              priorSource !== undefined &&
              priorSource !== null &&
              priorSource.kind !== "local" &&
              priorPin !== undefined &&
              priorPin !== null &&
              priorPin.commitSha !== undefined &&
              priorPin.treeSha !== undefined &&
              priorPin.commitSha === priorPin.treeSha;
            const sameSource =
              replacementAvailable &&
              previousLeased &&
              priorSource !== null &&
              priorSource !== undefined &&
              priorSource.kind === "registry" &&
              JSON.stringify(priorSource) === JSON.stringify(record.source);
            const samePin =
              previousLeased &&
              priorPin !== null &&
              priorPin !== undefined &&
              priorPin.integrity === finalPin.integrity &&
              priorPin.version === finalPin.version &&
              priorPin.commitSha === finalPin.commitSha;
            const stageForPrevious =
              sameSource &&
              samePin &&
              previousDir !== null &&
              previousRevisionAfter !== null &&
              previousRevisionAfter.endsWith(
                `-${createHash("sha256")
                  .update(finalPin.integrity ?? "")
                  .digest("hex")
                  .slice(0, 6)}`
              ) &&
              !existsSync(previousDir) &&
              otherRevisionLeasesClear;
            if (stageForPrevious) {
              renameSync(stageDir, previousDir);
              previousRevisionAfter = oldRevision;
              previousPinAfter = record.pin;
              previousSourceAfter = record.source;
            }
            if (!stageForPrevious) {
              renameSync(stageDir, repairedDir);
            }
            await repo.update(record.installId, {
              kind: loaded.kind,
              format: loaded.format,
              activeRevision: repairedRevision,
              ...(previousLeased
                ? {
                    previousRevision: previousRevisionAfter,
                    ...(previousPinAfter === null ||
                    previousSourceAfter === null
                      ? {}
                      : {
                          previousPin: previousPinAfter,
                          previousSource: previousSourceAfter,
                        }),
                  }
                : {
                    previousRevision: oldRevision,
                    previousPin: record.pin,
                    previousSource: record.source,
                  }),
              status: "active",
              errorSummary: null,
            });
            for (const [revision, dirPath] of [
              [oldRevision, oldDir] as const,
              ...(previousLeased && !stageForPrevious && previousDir !== null
                ? [[previous, previousDir] as const]
                : []),
              ...(previous !== null && !previousLeased
                ? previousOriginalDir === null
                  ? []
                  : [[previous, previousOriginalDir] as const]
                : []),
            ]) {
              revisionLeases.scheduleRevisionCleanup({
                installId: record.installId,
                revision,
                dirPath,
                isRetained: () =>
                  pluginService.isRevisionRetained(record.installId, revision),
              });
            }
            if (stageForPrevious) {
              return await pluginService.replaceRevisionsUnlocked(
                record.installId
              );
            }
          }

          const reloaded = await pluginService.reloadUnlocked(record.installId);
          if (!reloaded) {
            throw new ApiError("PLUGIN_NOT_FOUND", {
              data: { installId: record.installId },
            });
          }
          return reloaded;
        } finally {
          if (existsSync(stageRoot)) {
            rmSync(stageRoot, { recursive: true, force: true });
          }
        }
      });
    },
  };
}

export type PluginInstallManager = ReturnType<
  typeof createPluginInstallManager
>;
