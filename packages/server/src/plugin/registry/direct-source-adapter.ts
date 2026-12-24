import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  isFloatingVersionPin,
  isValidGitCommitSha,
} from "@workspace/shared/plugin";
import type {
  DiscoverPage,
  DiscoverQuery,
  RegistryItemRef,
  RegistryItemSummary,
  RequestedPin,
  ResolvedPin,
} from "@workspace/shared/plugin";

import { ApiError } from "../../errors";
import { loadPluginDirectory } from "../manifest-loader";
import {
  assertExistingPathContained,
  resolveContainedPackagePath,
} from "../path-containment";
import { computeDirectoryIntegrity } from "./integrity";
import type {
  RegistryAdapter,
  RegistryAdapterContext,
  ResolvedRegistryItem,
} from "./types";

interface CachedDirectInspection {
  readonly name: string;
  readonly displayName?: string;
  readonly description?: string;
  readonly kind: "plugin" | "skill";
  readonly version: string;
  readonly commitSha?: string;
}

function isLocalDirectoryTarget(
  url: string,
  directMode?: "git" | "local"
): boolean {
  if (directMode === "local") {
    return true;
  }
  if (directMode === "git") {
    return false;
  }
  if (url.startsWith("file://")) {
    const p = fileURLToPath(url);
    return existsSync(p) && !existsSync(path.join(p, "HEAD"));
  }
  if (path.isAbsolute(url) || url.startsWith("./") || url.startsWith("../")) {
    return !url.endsWith(".git") && !existsSync(path.join(url, "HEAD"));
  }
  return false;
}

function copyPackageTreeContained(sourceRoot: string, targetDir: string): void {
  const rootReal = realpathSync(sourceRoot);
  mkdirSync(targetDir, { recursive: true });
  const visitedDirs = new Set<string>();

  const walk = (currentDir: string, relPrefix: string) => {
    const currentReal = realpathSync(currentDir);
    if (visitedDirs.has(currentReal)) {
      throw new ApiError("PLUGIN_PATH_CONTAINMENT_VIOLATION", {
        data: {
          path: relPrefix || ".",
          reason: `Symlink directory cycle detected at "${relPrefix || "."}".`,
        },
      });
    }
    visitedDirs.add(currentReal);
    try {
      for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
        if (entry.name === ".git") {
          continue;
        }
        const fullPath = path.join(currentDir, entry.name);
        const stat = lstatSync(fullPath);
        if (stat.isSymbolicLink()) {
          // Verify symlink stays strictly inside rootReal, then copy resolved target.
          const targetReal = assertExistingPathContained(rootReal, fullPath);
          const targetStat = lstatSync(targetReal);
          const dest = path.join(targetDir, relPrefix, entry.name);
          if (targetStat.isDirectory()) {
            mkdirSync(dest, { recursive: true });
            walk(targetReal, path.join(relPrefix, entry.name));
          } else if (targetStat.isFile()) {
            cpSync(targetReal, dest);
          }
          continue;
        }
        const dest = path.join(targetDir, relPrefix, entry.name);
        if (stat.isDirectory()) {
          mkdirSync(dest, { recursive: true });
          walk(fullPath, path.join(relPrefix, entry.name));
        } else if (stat.isFile()) {
          cpSync(fullPath, dest);
        }
      }
    } finally {
      visitedDirs.delete(currentReal);
    }
  };

  walk(rootReal, "");
}

function resolvePackageSubdir(rootDir: string, subpath?: string): string {
  if (!subpath || subpath.trim() === "" || subpath.trim() === ".") {
    return realpathSync(rootDir);
  }
  const normalized = subpath.startsWith("./") ? subpath : `./${subpath}`;
  return resolveContainedPackagePath(realpathSync(rootDir), normalized);
}

/**
 * Adapter Class 4: Direct Git Repository & Direct Local Directory Sources.
 *
 * - Git repositories reuse host Git credentials, disable Git hooks and
 *   recursive submodules, and pin an immutable 40-char `commitSha` + `dir-sha256`.
 * - Local directories produce immutable `managed-copy` snapshots with strict
 *   path containment and `dir-sha256` digests.
 */
export function createDirectSourceAdapter(
  ctx: RegistryAdapterContext
): RegistryAdapter {
  const { source, cache } = ctx;
  const localMode = isLocalDirectoryTarget(
    source.url,
    source.config.directMode
  );

  const inspectLocalDir = (
    dirPath: string
  ): {
    readonly loaded: Extract<
      ReturnType<typeof loadPluginDirectory>,
      { ok: true }
    >;
    readonly resolvedRoot: string;
  } => {
    const resolvedRoot = resolvePackageSubdir(dirPath, source.config.subpath);
    const scratchData = mkdtempSync(
      path.join(tmpdir(), "aify-direct-inspect-")
    );
    try {
      const loaded = loadPluginDirectory(resolvedRoot, {
        pluginDataDir: scratchData,
        allowStandaloneSkill: true,
      });
      if (!loaded.ok) {
        throw new ApiError("PLUGIN_MANIFEST_INVALID", {
          data: { code: loaded.code, reason: loaded.message },
          message: loaded.message,
        });
      }
      return { loaded, resolvedRoot };
    } finally {
      rmSync(scratchData, { recursive: true, force: true });
    }
  };

  return {
    kind: "direct-source",

    async discover(query: DiscoverQuery): Promise<DiscoverPage> {
      const cached = await cache.getOrFetch<CachedDirectInspection>({
        key: `direct-source:${source.sourceId}:${source.url}:${source.config.branch ?? ""}:${source.config.subpath ?? ""}`,
        namespace: source.namespace,
        ttlMs: source.config.cacheTtlMs,
        offlineOnly: query.offlineOnly,
        refreshCache: query.refreshCache,
        fetcher: async () => {
          if (localMode) {
            const localDir = source.url.startsWith("file://")
              ? fileURLToPath(source.url)
              : source.url;
            const { loaded } = inspectLocalDir(localDir);
            return {
              name: loaded.manifest.name,
              ...(loaded.manifest.displayName
                ? { displayName: loaded.manifest.displayName }
                : {}),
              ...(loaded.manifest.description
                ? { description: loaded.manifest.description }
                : {}),
              kind: loaded.kind === "skill" ? "skill" : "plugin",
              version: loaded.manifest.version,
            };
          }

          const commitSha = await ctx.git.resolveRef(
            source.url,
            source.config.branch
          );
          const tempClone = mkdtempSync(path.join(tmpdir(), "aify-git-disc-"));
          try {
            await ctx.git.cloneAtCommit(source.url, commitSha, tempClone);
            const { loaded } = inspectLocalDir(tempClone);
            return {
              name: loaded.manifest.name,
              ...(loaded.manifest.displayName
                ? { displayName: loaded.manifest.displayName }
                : {}),
              ...(loaded.manifest.description
                ? { description: loaded.manifest.description }
                : {}),
              kind: loaded.kind === "skill" ? "skill" : "plugin",
              version: loaded.manifest.version,
              commitSha,
            };
          } finally {
            rmSync(tempClone, { recursive: true, force: true });
          }
        },
      });

      const info = cached.data;
      let items: RegistryItemSummary[] = [
        {
          canonicalId: `${source.namespace}/${info.name}`,
          namespace: source.namespace,
          name: info.name,
          ...(info.displayName ? { displayName: info.displayName } : {}),
          ...(info.description ? { description: info.description } : {}),
          kind: info.kind,
          latestVersion: info.version,
          locator: source.url,
          ...(localMode ? {} : { repository: source.url }),
        },
      ];

      if (query.kind !== undefined) {
        items = items.filter((item) => item.kind === query.kind);
      }
      const needle = query.query?.trim().toLowerCase() ?? "";
      if (needle !== "") {
        items = items.filter(
          (item) =>
            item.name.toLowerCase().includes(needle) ||
            (item.description?.toLowerCase().includes(needle) ?? false)
        );
      }

      return {
        sourceNamespace: source.namespace,
        adapterKind: "direct-source",
        items,
        cachedAt: cached.cachedAt,
        stale: cached.stale,
      };
    },

    async resolve(
      itemRef: RegistryItemRef,
      pin?: RequestedPin
    ): Promise<ResolvedRegistryItem> {
      if (pin?.version !== undefined && isFloatingVersionPin(pin.version)) {
        throw new ApiError("PLUGIN_PIN_INVALID", {
          data: {
            canonicalId: itemRef.canonicalId ?? source.namespace,
            reason: `Floating version pin "${pin.version}" is rejected at lock time.`,
          },
        });
      }

      if (localMode) {
        const localDir = source.url.startsWith("file://")
          ? fileURLToPath(source.url)
          : source.url;
        const { loaded, resolvedRoot } = inspectLocalDir(localDir);
        const canonicalPrefix = source.namespace.startsWith("@")
          ? source.namespace
          : "local";
        const canonicalId =
          itemRef.canonicalId ?? `${canonicalPrefix}/${loaded.manifest.name}`;
        const kind = loaded.kind === "skill" ? "skill" : "plugin";

        return {
          canonicalId,
          name: loaded.manifest.name,
          ...(loaded.manifest.displayName
            ? { displayName: loaded.manifest.displayName }
            : {}),
          ...(loaded.manifest.description
            ? { description: loaded.manifest.description }
            : {}),
          kind,
          format: loaded.format,
          source: {
            kind: "local",
            locator: resolvedRoot,
            ...(source.namespace.startsWith("@")
              ? { registryNamespace: source.namespace }
              : {}),
          },
          pin: {
            version: loaded.manifest.version,
          },
          registryDependencies: loaded.manifest.registryDependencies ?? {},
          materialize(stagingDir: string) {
            try {
              copyPackageTreeContained(resolvedRoot, stagingDir);
              const integrity = computeDirectoryIntegrity(stagingDir);
              return Promise.resolve({
                integrity,
                pin: {
                  version: loaded.manifest.version,
                  integrity,
                },
              });
            } catch (error) {
              return Promise.reject(
                error instanceof Error ? error : new Error(String(error))
              );
            }
          },
        };
      }

      // Git repository direct source
      if (pin?.commitSha !== undefined && !isValidGitCommitSha(pin.commitSha)) {
        throw new ApiError("PLUGIN_PIN_INVALID", {
          data: {
            canonicalId: itemRef.canonicalId ?? source.url,
            reason: `Git commitSha "${pin.commitSha}" must be a 40-char lowercase SHA.`,
          },
        });
      }

      const commitSha =
        pin?.commitSha ??
        (await ctx.git.resolveRef(
          source.url,
          pin?.ref ?? source.config.branch
        ));
      if (!isValidGitCommitSha(commitSha)) {
        throw new ApiError("PLUGIN_PIN_INVALID", {
          data: {
            canonicalId: itemRef.canonicalId ?? source.url,
            reason: `Could not resolve a 40-char Git commitSha for ${source.url}.`,
          },
        });
      }

      const inspectDir = mkdtempSync(path.join(tmpdir(), "aify-git-resolve-"));
      let inspected: ReturnType<typeof inspectLocalDir>;
      try {
        await ctx.git.cloneAtCommit(source.url, commitSha, inspectDir);
        inspected = inspectLocalDir(inspectDir);
      } finally {
        rmSync(inspectDir, { recursive: true, force: true });
      }

      const { loaded } = inspected;
      const canonicalPrefix = source.namespace.startsWith("@")
        ? source.namespace
        : "git";
      const canonicalId =
        itemRef.canonicalId ?? `${canonicalPrefix}/${loaded.manifest.name}`;
      const kind = loaded.kind === "skill" ? "skill" : "plugin";

      return {
        canonicalId,
        name: loaded.manifest.name,
        ...(loaded.manifest.displayName
          ? { displayName: loaded.manifest.displayName }
          : {}),
        ...(loaded.manifest.description
          ? { description: loaded.manifest.description }
          : {}),
        kind,
        format: loaded.format,
        source: {
          kind: "git",
          locator: source.url,
          ...(source.namespace.startsWith("@")
            ? { registryNamespace: source.namespace }
            : {}),
        },
        pin: {
          version: loaded.manifest.version,
          commitSha,
        },
        registryDependencies: loaded.manifest.registryDependencies ?? {},
        async materialize(stagingDir: string) {
          const cloneDir = mkdtempSync(path.join(tmpdir(), "aify-git-stage-"));
          try {
            await ctx.git.cloneAtCommit(source.url, commitSha, cloneDir);
            const pkgDir = resolvePackageSubdir(
              cloneDir,
              source.config.subpath
            );
            copyPackageTreeContained(pkgDir, stagingDir);
            const integrity = computeDirectoryIntegrity(stagingDir);
            const finalPin: ResolvedPin = {
              version: loaded.manifest.version,
              commitSha,
              integrity,
            };
            return { integrity, pin: finalPin };
          } finally {
            rmSync(cloneDir, { recursive: true, force: true });
          }
        },
      };
    },
  };
}
