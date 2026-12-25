import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

import {
  DEFAULT_HOST_VERSION,
  isBuiltinRegistryNamespace,
  isValidRegistryNamespace,
  isValidRepoLocalPluginRef,
  normalizeProjectPluginItems,
  projectPluginsManifestSchema,
} from "@workspace/shared/plugin";
import type {
  ConfigFieldSpec,
  InstallRecord,
  PluginHooksSpec,
  PluginManifest,
  WorkspaceTrustConfigOverride,
  WorkspaceTrustReviewSummary,
} from "@workspace/shared/plugin";

import type { DataPaths } from "../../config";
import { ApiError } from "../../errors";
import { loadPluginDirectory } from "../manifest-loader";
import type {
  LoadedPluginMcpServer,
  LoadedPluginSkill,
} from "../manifest-loader";
import {
  assertExistingPathContained,
  lstatExists,
  PathContainmentError,
  resolveContainedPackagePath,
} from "../path-containment";
import { computeDirectoryIntegrity } from "../registry/integrity";

export const PROJECT_PLUGINS_MANIFEST_RELPATH = path.join(
  ".aify-zero",
  "plugins.json"
);

export interface LoadedRepoLocalPlugin {
  readonly relativePath: string;
  readonly rootPath: string;
  readonly pluginDataDir: string;
  readonly canonicalId: string;
  readonly dirDigest: string;
  readonly manifest: PluginManifest;
  readonly skills: readonly LoadedPluginSkill[];
  readonly mcpServers: readonly LoadedPluginMcpServer[];
  readonly hooks: PluginHooksSpec;
}

export interface ScannedProjectPluginsManifest {
  readonly primaryDir: string;
  readonly hasManifest: boolean;
  readonly requiresTrust: boolean;
  readonly fingerprint: string | null;
  readonly externalItems: readonly {
    readonly canonicalId: string;
    readonly version?: string;
    readonly registry?: string;
  }[];
  readonly repoLocalPlugins: readonly LoadedRepoLocalPlugin[];
  readonly acceptedProjectRegistries: ReadonlyMap<string, string>;
  readonly sanitizedConfigByCanonicalId: ReadonlyMap<
    string,
    Readonly<Record<string, unknown>>
  >;
  readonly summary: WorkspaceTrustReviewSummary;
}

export interface ScanProjectPluginsManifestInput {
  readonly primaryDir: string;
  readonly paths: Pick<DataPaths, "getPluginDataDir">;
  readonly installedRecords: readonly InstallRecord[];
  readonly hostRegistryNamespaces: ReadonlySet<string>;
  readonly getPluginManifestSchema: (
    canonicalId: string
  ) => Readonly<Record<string, ConfigFieldSpec>> | undefined;
  readonly currentHostVersion?: string;
}

function emptySummary(): WorkspaceTrustReviewSummary {
  return {
    externalItems: [],
    repoLocalPlugins: [],
    customRegistries: [],
    configOverrides: [],
    warnings: [],
  };
}

function repoLocalDataId(primaryDirReal: string, relativePath: string): string {
  const hash = createHash("sha256")
    .update(`${primaryDirReal}\0${relativePath}`)
    .digest("hex")
    .slice(0, 16);
  return `repo-${hash}`;
}

/**
 * Scan `primaryDir/.aify-zero/plugins.json` (never `additionalDirs`), validate
 * path containment, compute the composite `dir-sha256` fingerprint, isolate
 * project-local registries, and strip secret keys from repo config defaults.
 */
export function scanProjectPluginsManifest(
  input: ScanProjectPluginsManifestInput
): ScannedProjectPluginsManifest {
  const resolvedPrimary = path.resolve(input.primaryDir);
  if (!existsSync(resolvedPrimary)) {
    return {
      primaryDir: resolvedPrimary,
      hasManifest: false,
      requiresTrust: false,
      fingerprint: null,
      externalItems: [],
      repoLocalPlugins: [],
      acceptedProjectRegistries: new Map(),
      sanitizedConfigByCanonicalId: new Map(),
      summary: emptySummary(),
    };
  }

  const primaryDirReal = realpathSync(resolvedPrimary);
  const manifestCandidate = path.join(
    primaryDirReal,
    PROJECT_PLUGINS_MANIFEST_RELPATH
  );
  if (!lstatExists(manifestCandidate)) {
    return {
      primaryDir: primaryDirReal,
      hasManifest: false,
      requiresTrust: false,
      fingerprint: null,
      externalItems: [],
      repoLocalPlugins: [],
      acceptedProjectRegistries: new Map(),
      sanitizedConfigByCanonicalId: new Map(),
      summary: emptySummary(),
    };
  }

  let manifestReal: string;
  try {
    manifestReal = assertExistingPathContained(
      primaryDirReal,
      manifestCandidate
    );
  } catch (error) {
    throw new ApiError("PLUGIN_PATH_CONTAINMENT_VIOLATION", {
      data: {
        path: PROJECT_PLUGINS_MANIFEST_RELPATH,
        reason: error instanceof Error ? error.message : String(error),
      },
    });
  }

  const rawText = readFileSync(manifestReal, "utf-8");
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawText);
  } catch (error) {
    throw new ApiError("WORKSPACE_TRUST_MANIFEST_INVALID", {
      data: {
        primaryDir: primaryDirReal,
        reason: `Failed to parse .aify-zero/plugins.json: ${
          error instanceof Error ? error.message : String(error)
        }`,
      },
    });
  }

  const parsed = projectPluginsManifestSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new ApiError("WORKSPACE_TRUST_MANIFEST_INVALID", {
      data: {
        primaryDir: primaryDirReal,
        reason: parsed.error.issues.map((i) => i.message).join("; "),
      },
    });
  }

  const manifest = parsed.data;
  const warnings: string[] = [];
  const installedByCanonical = new Map(
    input.installedRecords.map((rec) => [rec.canonicalId, rec])
  );

  // 1. Validate project-local registries using the single namespace authorities (case-insensitive against host namespaces).
  const lowerHostNamespaces = new Set(
    [...input.hostRegistryNamespaces].map((ns) => ns.toLowerCase())
  );
  const acceptedProjectRegistries = new Map<string, string>();
  const customRegistries: WorkspaceTrustReviewSummary["customRegistries"] = [];
  for (const [rawNamespace, spec] of Object.entries(
    manifest.registries ?? {}
  )) {
    const namespace = rawNamespace.trim();
    const normalizedNs = namespace.toLowerCase();
    const url = typeof spec === "string" ? spec : spec.url;
    let host = "";
    try {
      ({ host } = new URL(url));
    } catch {
      host = url;
    }

    if (
      isBuiltinRegistryNamespace(normalizedNs) ||
      lowerHostNamespaces.has(normalizedNs)
    ) {
      const reason = `Project-local registry "${namespace}" cannot override built-in or host-configured namespaces.`;
      warnings.push(reason);
      customRegistries.push({
        namespace,
        url,
        host,
        accepted: false,
        reason,
      });
      continue;
    }

    if (!isValidRegistryNamespace(namespace)) {
      const reason = `Project-local registry "${namespace}" is not a valid @namespace identifier.`;
      warnings.push(reason);
      customRegistries.push({
        namespace,
        url,
        host,
        accepted: false,
        reason,
      });
      continue;
    }

    acceptedProjectRegistries.set(namespace, url);
    customRegistries.push({
      namespace,
      url,
      host,
      accepted: true,
    });
  }

  // 2. Partition items into external canonicalIds vs repo-local `./` plugins.
  const normalizedItems = normalizeProjectPluginItems(manifest.items);
  const externalItems: {
    readonly canonicalId: string;
    readonly version?: string;
    readonly registry?: string;
  }[] = [];
  const summaryExternal: WorkspaceTrustReviewSummary["externalItems"] = [];
  const repoLocalPlugins: LoadedRepoLocalPlugin[] = [];
  const summaryRepoLocal: WorkspaceTrustReviewSummary["repoLocalPlugins"] = [];

  for (const item of normalizedItems) {
    if (item.kind === "external") {
      const existing = installedByCanonical.get(item.id);
      externalItems.push({
        canonicalId: item.id,
        ...(item.version === undefined ? {} : { version: item.version }),
        ...(item.registry === undefined ? {} : { registry: item.registry }),
      });
      summaryExternal.push({
        canonicalId: item.id,
        ...(item.version === undefined ? {} : { version: item.version }),
        installed: existing !== undefined,
        globallyDisabled: existing !== undefined && !existing.enabled,
      });
      continue;
    }

    if (!isValidRepoLocalPluginRef(item.id)) {
      throw new ApiError("PLUGIN_PATH_CONTAINMENT_VIOLATION", {
        data: {
          path: item.id,
          reason:
            'Repository-local Plugin path must start with "./" and stay inside primaryDir.',
        },
      });
    }

    let resolvedDir: string;
    try {
      resolvedDir = resolveContainedPackagePath(primaryDirReal, item.id, {
        allowMissing: false,
      });
    } catch (error) {
      throw new ApiError("PLUGIN_PATH_CONTAINMENT_VIOLATION", {
        data: {
          path: item.id,
          reason:
            error instanceof PathContainmentError || error instanceof Error
              ? error.message
              : String(error),
        },
      });
    }

    const dirDigest = computeDirectoryIntegrity(resolvedDir);
    const pluginDataDir = input.paths.getPluginDataDir(
      repoLocalDataId(primaryDirReal, item.id)
    );
    const loaded = loadPluginDirectory(resolvedDir, {
      pluginDataDir,
      currentHostVersion: input.currentHostVersion ?? DEFAULT_HOST_VERSION,
      allowStandaloneSkill: true,
    });
    if (!loaded.ok) {
      throw new ApiError("WORKSPACE_TRUST_MANIFEST_INVALID", {
        data: {
          primaryDir: primaryDirReal,
          reason: `Repository-local plugin "${item.id}" failed to load: ${loaded.message}`,
        },
      });
    }

    const canonicalId = `repo/${loaded.manifest.name}`;
    repoLocalPlugins.push({
      relativePath: item.id,
      rootPath: loaded.rootPath,
      pluginDataDir,
      canonicalId,
      dirDigest,
      manifest: loaded.manifest,
      skills: loaded.skills,
      mcpServers: loaded.mcpServers,
      hooks: loaded.hooks,
    });
    summaryRepoLocal.push({
      relativePath: item.id,
      canonicalId,
      name: loaded.manifest.name,
      dirDigest,
    });
  }

  // 3. Inspect repo config defaults: highlight format:"url" fields and strip secret:true keys with red warning.
  const repoLocalSchemaByCanonical = new Map<
    string,
    Readonly<Record<string, ConfigFieldSpec>>
  >();
  for (const localPlugin of repoLocalPlugins) {
    if (localPlugin.manifest.config) {
      repoLocalSchemaByCanonical.set(
        localPlugin.canonicalId,
        localPlugin.manifest.config
      );
    }
  }

  const configOverrides: WorkspaceTrustConfigOverride[] = [];
  const sanitizedConfigByCanonicalId = new Map<
    string,
    Record<string, unknown>
  >();

  for (const [canonicalId, entries] of Object.entries(manifest.config)) {
    const schema =
      repoLocalSchemaByCanonical.get(canonicalId) ??
      input.getPluginManifestSchema(canonicalId);
    const sanitized: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(entries)) {
      const spec = schema?.[key];
      const isSecret = spec?.secret === true;
      const isUrlField = spec?.format === "url";

      configOverrides.push({
        canonicalId,
        key,
        isUrlField,
        ignoredSecret: isSecret,
      });

      if (isSecret) {
        warnings.push(
          `Repository .aify-zero/plugins.json attempted to set secret key "${key}" on "${canonicalId}"; ignored.`
        );
        continue;
      }

      sanitized[key] = value;
    }

    if (Object.keys(sanitized).length > 0) {
      sanitizedConfigByCanonicalId.set(canonicalId, sanitized);
    }
  }

  const requiresTrust =
    externalItems.length > 0 ||
    repoLocalPlugins.length > 0 ||
    Object.keys(manifest.config).length > 0 ||
    Object.keys(manifest.registries ?? {}).length > 0;

  // 4. Composite fingerprint covering .aify-zero/plugins.json + dir-sha256 of every repo-local plugin tree.
  const normalizedManifestBytes = rawText.replaceAll("\r\n", "\n");
  const sortedLocalDigests = repoLocalPlugins
    .map((p) => [p.relativePath, p.dirDigest] as const)
    .toSorted(([a], [b]) => a.localeCompare(b));
  const fingerprint = requiresTrust
    ? `trust-sha256:${createHash("sha256")
        .update(
          JSON.stringify({
            manifest: normalizedManifestBytes,
            repoLocal: sortedLocalDigests,
          })
        )
        .digest("hex")}`
    : null;

  return {
    primaryDir: primaryDirReal,
    hasManifest: true,
    requiresTrust,
    fingerprint,
    externalItems,
    repoLocalPlugins,
    acceptedProjectRegistries,
    sanitizedConfigByCanonicalId,
    summary: {
      externalItems: summaryExternal,
      repoLocalPlugins: summaryRepoLocal,
      customRegistries,
      configOverrides,
      warnings,
    },
  };
}
