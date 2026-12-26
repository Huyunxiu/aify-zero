import { existsSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";

import { Extension } from "@workspace/agent";
import type { ExtensionAPI, ResourceLease } from "@workspace/agent";
import { logger } from "@workspace/shared/logger";

interface PendingRevisionCleanup {
  readonly installId: string;
  readonly revision: string;
  readonly dirPath: string;
  readonly isRetained?: () => boolean;
}

interface PendingInstallCleanup {
  readonly installId: string;
  readonly installDir: string;
}

function leaseKey(installId: string, revision: string): string {
  return `${installId}\0${revision}`;
}

function removeDirQuietly(dirPath: string): boolean {
  if (!existsSync(dirPath)) {
    return false;
  }
  try {
    rmSync(dirPath, { recursive: true, force: true });
    return true;
  } catch (error) {
    logger.warn(`[plugin-gc] failed to remove "${dirPath}"`, error);
    return false;
  }
}

/**
 * Tracks active `Resource Lease` holds over immutable `managed-copy` Install
 * Revisions so obsolete revision directories are deleted lazily only after
 * every active `Assembly Generation` (including Subagents and Extension Tasks)
 * finishes releasing its leases (ADR 0089 §6.5).
 */
export function createPluginRevisionLeaseRegistry() {
  const counts = new Map<string, number>();
  const pendingRevisions = new Map<string, PendingRevisionCleanup>();
  const pendingInstalls = new Map<string, PendingInstallCleanup>();

  const activeCountForInstall = (installId: string): number => {
    const prefix = `${installId}\0`;
    let total = 0;
    for (const [key, count] of counts.entries()) {
      if (key.startsWith(prefix)) {
        total += count;
      }
    }
    return total;
  };

  const tryDrainPending = (installId: string, revision: string): void => {
    const key = leaseKey(installId, revision);
    if ((counts.get(key) ?? 0) === 0) {
      const pendingRev = pendingRevisions.get(key);
      if (pendingRev !== undefined) {
        pendingRevisions.delete(key);
        if (!pendingRev.isRetained?.()) {
          removeDirQuietly(pendingRev.dirPath);
        }
      }
    }

    if (activeCountForInstall(installId) === 0) {
      const pendingInstall = pendingInstalls.get(installId);
      if (pendingInstall !== undefined) {
        pendingInstalls.delete(installId);
        removeDirQuietly(pendingInstall.installDir);
      }
    }
  };

  return {
    /** Acquire one idempotent `ResourceLease` pinning `(installId, revision)` on disk. */
    acquire(installId: string, revision: string): ResourceLease {
      const key = leaseKey(installId, revision);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      let released = false;

      return {
        get released() {
          return released;
        },
        release: () => {
          if (released) {
            return Promise.resolve();
          }
          released = true;
          const next = (counts.get(key) ?? 1) - 1;
          if (next <= 0) {
            counts.delete(key);
          } else {
            counts.set(key, next);
          }
          tryDrainPending(installId, revision);
          return Promise.resolve();
        },
      };
    },

    /** Active lease count for one revision, or across all revisions of `installId` when `revision` is omitted. */
    activeLeaseCount(installId: string, revision?: string): number {
      if (revision === undefined) {
        return activeCountForInstall(installId);
      }
      return counts.get(leaseKey(installId, revision)) ?? 0;
    },

    /** Whether an obsolete revision is currently deferred waiting on active leases. */
    hasPendingCleanup(installId: string, revision?: string): boolean {
      if (revision === undefined) {
        if (pendingInstalls.has(installId)) {
          return true;
        }
        const prefix = `${installId}\0`;
        for (const key of pendingRevisions.keys()) {
          if (key.startsWith(prefix)) {
            return true;
          }
        }
        return false;
      }
      return pendingRevisions.has(leaseKey(installId, revision));
    },

    /**
     * Delete one superseded revision directory immediately when unleased, or
     * defer deletion until the last `ResourceLease` on that revision releases.
     */
    scheduleRevisionCleanup(input: {
      readonly installId: string;
      readonly revision: string;
      readonly dirPath: string;
      readonly isRetained?: () => boolean;
    }): { readonly deletedImmediately: boolean; readonly deferred: boolean } {
      if (input.isRetained?.()) {
        return { deletedImmediately: false, deferred: false };
      }
      const key = leaseKey(input.installId, input.revision);
      if ((counts.get(key) ?? 0) === 0) {
        pendingRevisions.delete(key);
        const deleted = removeDirQuietly(input.dirPath);
        return { deletedImmediately: deleted, deferred: false };
      }
      pendingRevisions.set(key, input);
      return { deletedImmediately: false, deferred: true };
    },

    /**
     * Delete an uninstalled `managed-copy` plugin directory immediately when no
     * `Assembly Generation` holds a lease on it, or defer until all leases release.
     */
    scheduleInstallCleanup(
      installId: string,
      installDir: string
    ): { readonly deletedImmediately: boolean; readonly deferred: boolean } {
      if (activeCountForInstall(installId) === 0) {
        pendingInstalls.delete(installId);
        const deleted = removeDirQuietly(installDir);
        return { deletedImmediately: deleted, deferred: false };
      }
      pendingInstalls.set(installId, { installId, installDir });
      return { deletedImmediately: false, deferred: true };
    },

    /**
     * Startup sweep removing leftover `.staging` directories and any revision
     * directory not retained as `activeRevision` or `previousRevision` (nor leased).
     */
    sweepOrphanedRevisions(input: {
      readonly pluginsRootDir: string;
      readonly stagingRootDir: string;
      readonly retainedByInstallId: ReadonlyMap<string, ReadonlySet<string>>;
    }): string[] {
      const removed: string[] = [];

      if (existsSync(input.stagingRootDir)) {
        for (const entry of readdirSync(input.stagingRootDir, {
          withFileTypes: true,
        })) {
          const fullPath = path.join(input.stagingRootDir, entry.name);
          if (removeDirQuietly(fullPath)) {
            removed.push(fullPath);
          }
        }
      }

      if (!existsSync(input.pluginsRootDir)) {
        return removed;
      }

      const stagingBase = path.basename(input.stagingRootDir);
      for (const installEntry of readdirSync(input.pluginsRootDir, {
        withFileTypes: true,
      })) {
        if (!installEntry.isDirectory() || installEntry.name === stagingBase) {
          continue;
        }
        const installId = installEntry.name;
        const installDir = path.join(input.pluginsRootDir, installId);
        const retained = input.retainedByInstallId.get(installId);

        if (retained === undefined) {
          if (
            activeCountForInstall(installId) === 0 &&
            removeDirQuietly(installDir)
          ) {
            removed.push(installDir);
          }
          continue;
        }

        for (const revEntry of readdirSync(installDir, {
          withFileTypes: true,
        })) {
          if (!revEntry.isDirectory()) {
            continue;
          }
          const revision = revEntry.name;
          if (retained.has(revision)) {
            continue;
          }
          if ((counts.get(leaseKey(installId, revision)) ?? 0) > 0) {
            continue;
          }
          const revDir = path.join(installDir, revision);
          if (removeDirQuietly(revDir)) {
            removed.push(revDir);
          }
        }
      }

      return removed;
    },
  };
}

export type PluginRevisionLeaseRegistry = ReturnType<
  typeof createPluginRevisionLeaseRegistry
>;

export const PLUGIN_REVISION_LEASE_EXTENSION_ID = "plugin-revision-lease";

export interface PluginRevisionLeaseExtensionOptions {
  readonly revisions: readonly {
    readonly installId: string;
    readonly revision: string;
  }[];
  readonly acquire: (installId: string, revision: string) => ResourceLease;
}

/**
 * Lightweight kernel-side Extension that binds `managed-copy` Install Revision
 * leases to one `Assembly Generation`, acquiring them inside `init()` and
 * releasing them in `dispose()` so pre-registration assembly failures never leak leases.
 */
export class PluginRevisionLeaseExtension extends Extension {
  readonly #revisions: readonly {
    readonly installId: string;
    readonly revision: string;
  }[];
  readonly #acquire: (installId: string, revision: string) => ResourceLease;
  #leases: ResourceLease[] = [];

  constructor(options: PluginRevisionLeaseExtensionOptions) {
    super({
      id: PLUGIN_REVISION_LEASE_EXTENSION_ID,
      name: "Plugin Revision Leases",
    });
    this.#revisions = options.revisions;
    this.#acquire = options.acquire;
  }

  override init(_api: ExtensionAPI): void {
    if (this.#leases.length > 0) {
      return;
    }
    for (const { installId, revision } of this.#revisions) {
      this.#leases.push(this.#acquire(installId, revision));
    }
  }

  override async dispose(): Promise<void> {
    const toRelease = this.#leases;
    this.#leases = [];
    await Promise.all(toRelease.map((lease) => lease.release()));
  }
}
