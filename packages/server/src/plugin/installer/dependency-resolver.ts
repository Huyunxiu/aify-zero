import {
  isFloatingVersionPin,
  isValidGitCommitSha,
  isValidSemver,
  isValidSemverRange,
  satisfiesSemverRange,
  selectMaxSatisfyingVersion,
} from "@workspace/shared/plugin";
import type {
  InstallRecord,
  RegistryItemRef,
  RequestedPin,
  ResolvedPin,
} from "@workspace/shared/plugin";

import { ApiError } from "../../errors";
import type { RegistryService } from "../registry/registry.service";
import type { ResolvedRegistryItem } from "../registry/types";

export interface PlannedInstallNode {
  readonly action: "install";
  readonly canonicalId: string;
  readonly installedBy: "operator" | "dependency";
  readonly artifact: ResolvedRegistryItem;
  readonly dependencies: readonly string[];
  readonly dependedBy: readonly string[];
}

export interface PlannedReuseNode {
  readonly action: "reuse";
  readonly canonicalId: string;
  readonly installedBy: InstallRecord["installedBy"];
  readonly existingRecord: InstallRecord;
  readonly dependencies: readonly string[];
  readonly dependedBy: readonly string[];
}

export type PlannedDagNode = PlannedInstallNode | PlannedReuseNode;

export interface ResolvedInstallDag {
  readonly rootCanonicalId: string;
  /** Topologically sorted nodes: dependencies first, root last. */
  readonly orderedNodes: readonly PlannedDagNode[];
}

interface ConstraintEntry {
  readonly requester: string;
  readonly constraint: string;
}

export function pinSatisfiesConstraint(
  pin: ResolvedPin,
  constraint: string
): boolean {
  const trimmed = constraint.trim();
  if (isValidGitCommitSha(trimmed)) {
    return pin.commitSha === trimmed;
  }
  if (pin.version !== undefined && isValidSemver(pin.version)) {
    if (isValidSemver(trimmed)) {
      return pin.version === trimmed;
    }
    if (isValidSemverRange(trimmed)) {
      return satisfiesSemverRange(pin.version, trimmed);
    }
  }
  return false;
}

export function constraintToRequestedPin(
  canonicalId: string,
  constraint: string
): RequestedPin {
  const trimmed = constraint.trim();
  if (isFloatingVersionPin(trimmed)) {
    throw new ApiError("PLUGIN_PIN_INVALID", {
      data: {
        canonicalId,
        reason: `Floating dependency constraint "${constraint}" is prohibited.`,
      },
    });
  }
  if (isValidGitCommitSha(trimmed)) {
    return { commitSha: trimmed };
  }
  if (isValidSemver(trimmed)) {
    return { version: trimmed };
  }
  if (isValidSemverRange(trimmed)) {
    return { range: trimmed };
  }
  throw new ApiError("PLUGIN_PIN_INVALID", {
    data: {
      canonicalId,
      reason: `Invalid dependency constraint "${constraint}".`,
    },
  });
}

/**
 * Expand the full `registryDependencies` DAG before installing:
 * - Detects and rejects circular dependencies immediately (`PLUGIN_DEPENDENCY_CYCLE`).
 * - Shares one single-version install per `canonicalId` across existing records
 *   and diamond branches, pruning stale outgoing edges when a diamond node narrows.
 * - Blocks incompatible version constraints naming every conflicting Plugin
 *   (`PLUGIN_DEPENDENCY_CONFLICT`).
 */
export async function resolveInstallDag(params: {
  readonly rootRef: RegistryItemRef;
  readonly rootPin?: RequestedPin;
  readonly registryService: Pick<RegistryService, "resolve">;
  readonly existingRecords: readonly InstallRecord[];
  readonly ephemeralRegistries?: ReadonlyMap<string, string>;
}): Promise<ResolvedInstallDag> {
  const existingByCanonical = new Map(
    params.existingRecords.map((record) => [record.canonicalId, record])
  );
  const resolveOpts =
    params.ephemeralRegistries === undefined
      ? undefined
      : { ephemeralRegistries: params.ephemeralRegistries };

  const rootArtifact = await params.registryService.resolve(
    params.rootRef,
    params.rootPin,
    resolveOpts
  );
  if (existingByCanonical.has(rootArtifact.canonicalId)) {
    throw new ApiError("PLUGIN_ALREADY_INSTALLED", {
      data: { canonicalId: rootArtifact.canonicalId },
    });
  }

  const artifactsByCanonical = new Map<string, ResolvedRegistryItem>([
    [rootArtifact.canonicalId, rootArtifact],
  ]);
  const reusedByCanonical = new Map<string, InstallRecord>();
  const constraintsByCanonical = new Map<string, ConstraintEntry[]>();
  const childrenByCanonical = new Map<string, Set<string>>();
  const parentsByCanonical = new Map<string, Set<string>>();
  /**
   * Keep every version seen for one canonical ID across re-resolutions.
   * A narrowed adapter result can carry only the requested version, so using
   * its list for the next narrowing would falsely reject a satisfiable DAG.
   */
  const availableVersionsByCanonical = new Map<string, Set<string>>();
  const rememberAvailableVersions = (
    canonicalId: string,
    versions: readonly string[] | undefined
  ): void => {
    let known = availableVersionsByCanonical.get(canonicalId);
    if (!known) {
      known = new Set<string>();
      availableVersionsByCanonical.set(canonicalId, known);
    }
    for (const version of versions ?? []) {
      known.add(version);
    }
  };
  rememberAvailableVersions(
    rootArtifact.canonicalId,
    rootArtifact.availableVersions
  );
  const visiting: string[] = [];

  const recordEdge = (parent: string, child: string): void => {
    let children = childrenByCanonical.get(parent);
    if (!children) {
      children = new Set();
      childrenByCanonical.set(parent, children);
    }
    children.add(child);

    let parents = parentsByCanonical.get(child);
    if (!parents) {
      parents = new Set();
      parentsByCanonical.set(child, parents);
    }
    parents.add(parent);
  };

  /** Remove outgoing edges and constraints authored by `requester` before re-expanding a narrowed version. */
  const pruneOutgoingEdges = (requester: string): void => {
    const oldChildren = childrenByCanonical.get(requester);
    if (oldChildren) {
      for (const child of oldChildren) {
        parentsByCanonical.get(child)?.delete(requester);
        const list = constraintsByCanonical.get(child);
        if (list) {
          const filtered = list.filter(
            (entry) => entry.requester !== requester
          );
          if (filtered.length > 0) {
            constraintsByCanonical.set(child, filtered);
          } else {
            constraintsByCanonical.delete(child);
          }
        }
      }
      childrenByCanonical.delete(requester);
    }
  };

  const addConstraint = (
    target: string,
    requester: string,
    constraint: string
  ): ConstraintEntry[] => {
    let list = constraintsByCanonical.get(target);
    if (!list) {
      list = [];
      constraintsByCanonical.set(target, list);
    }
    const filtered = list.filter((entry) => entry.requester !== requester);
    filtered.push({ requester, constraint });
    constraintsByCanonical.set(target, filtered);
    return filtered;
  };

  const expand = async (canonicalId: string): Promise<void> => {
    const artifact = artifactsByCanonical.get(canonicalId);
    if (!artifact) {
      return;
    }

    visiting.push(canonicalId);
    try {
      const deps = Object.entries(artifact.registryDependencies);
      for (const [depCanonicalId, rawConstraint] of deps) {
        const depRequestedPin = constraintToRequestedPin(
          depCanonicalId,
          rawConstraint
        );

        const cycleStart = visiting.indexOf(depCanonicalId);
        if (cycleStart !== -1) {
          const cycle = [...visiting.slice(cycleStart), depCanonicalId];
          throw new ApiError("PLUGIN_DEPENDENCY_CYCLE", {
            data: { cycle },
          });
        }

        recordEdge(canonicalId, depCanonicalId);
        const allConstraints = addConstraint(
          depCanonicalId,
          canonicalId,
          rawConstraint
        );

        // 1. Check already-installed records for single-version sharing.
        const existing = existingByCanonical.get(depCanonicalId);
        if (existing) {
          if (!pinSatisfiesConstraint(existing.pin, rawConstraint)) {
            const installedLabel =
              existing.pin.version ?? existing.pin.commitSha ?? "unknown";
            throw new ApiError("PLUGIN_DEPENDENCY_CONFLICT", {
              data: {
                canonicalId: depCanonicalId,
                reason: `"${canonicalId}" requires "${depCanonicalId}" (${rawConstraint}), but version "${installedLabel}" is already installed.`,
                conflictingPlugins: [canonicalId, depCanonicalId],
              },
            });
          }
          reusedByCanonical.set(depCanonicalId, existing);
          continue;
        }

        // 2. Check already-resolved nodes inside this install DAG (diamond deps).
        const alreadyResolved = artifactsByCanonical.get(depCanonicalId);
        if (alreadyResolved) {
          if (pinSatisfiesConstraint(alreadyResolved.pin, rawConstraint)) {
            continue;
          }

          const knownAvailableVersions =
            availableVersionsByCanonical.get(depCanonicalId);
          const available = knownAvailableVersions
            ? [...knownAvailableVersions]
            : [...(alreadyResolved.availableVersions ?? [])];
          const ranges = allConstraints.map((c) => c.constraint);
          const sharedVersion =
            available.length > 0 && ranges.every(isValidSemverRange)
              ? selectMaxSatisfyingVersion(available, ranges)
              : null;

          if (sharedVersion === null) {
            const requesters = [
              ...new Set(allConstraints.map((c) => c.requester)),
            ];
            throw new ApiError("PLUGIN_DEPENDENCY_CONFLICT", {
              data: {
                canonicalId: depCanonicalId,
                reason: `Conflicting constraints for "${depCanonicalId}": ${allConstraints
                  .map((c) => `${c.requester} requires ${c.constraint}`)
                  .join("; ")}.`,
                conflictingPlugins: requesters,
              },
            });
          }

          const unified = await params.registryService.resolve(
            { canonicalId: depCanonicalId },
            { version: sharedVersion },
            resolveOpts
          );
          // Prune stale edges and constraints from the superseded version before re-expanding.
          pruneOutgoingEdges(depCanonicalId);
          artifactsByCanonical.set(depCanonicalId, unified);
          rememberAvailableVersions(depCanonicalId, unified.availableVersions);
          await expand(depCanonicalId);
          continue;
        }

        // 3. Newly discovered dependency: resolve and recurse.
        const resolvedDep = await params.registryService.resolve(
          { canonicalId: depCanonicalId },
          depRequestedPin,
          resolveOpts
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
        rememberAvailableVersions(
          depCanonicalId,
          resolvedDep.availableVersions
        );
        await expand(depCanonicalId);
      }
    } finally {
      visiting.pop();
    }
  };

  await expand(rootArtifact.canonicalId);

  // Post-order topological sort rooted at `rootArtifact.canonicalId` naturally excludes any pruned orphans.
  const orderedIds: string[] = [];
  const emitted = new Set<string>();
  const sortStack = new Set<string>();

  const visitOrder = (id: string): void => {
    if (emitted.has(id)) {
      return;
    }
    if (sortStack.has(id)) {
      throw new ApiError("PLUGIN_DEPENDENCY_CYCLE", {
        data: { cycle: [...sortStack, id] },
      });
    }
    sortStack.add(id);
    for (const child of childrenByCanonical.get(id) ?? []) {
      visitOrder(child);
    }
    sortStack.delete(id);
    emitted.add(id);
    orderedIds.push(id);
  };

  visitOrder(rootArtifact.canonicalId);

  const reachableSet = new Set(orderedIds);
  const orderedNodes: PlannedDagNode[] = orderedIds.map((canonicalId) => {
    const dependencies = [
      ...(childrenByCanonical.get(canonicalId) ?? []),
    ].filter((id) => reachableSet.has(id));
    const dependedBy = [...(parentsByCanonical.get(canonicalId) ?? [])].filter(
      (id) => reachableSet.has(id)
    );
    const reused = reusedByCanonical.get(canonicalId);
    if (reused) {
      return {
        action: "reuse",
        canonicalId,
        installedBy: reused.installedBy,
        existingRecord: reused,
        dependencies,
        dependedBy,
      };
    }
    const artifact = artifactsByCanonical.get(canonicalId)!;
    return {
      action: "install",
      canonicalId,
      installedBy:
        canonicalId === rootArtifact.canonicalId ? "operator" : "dependency",
      artifact,
      dependencies,
      dependedBy,
    };
  });

  return {
    rootCanonicalId: rootArtifact.canonicalId,
    orderedNodes,
  };
}
