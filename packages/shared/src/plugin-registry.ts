import { z } from "zod";

import {
  compareSemver,
  configFieldSpecSchema,
  installRecordKindSchema,
  installedBySchema,
  isValidSemver,
  pluginHookEventSchema,
  pluginMcpServerSpecSchema,
  resolvedPinSchema,
} from "./plugin-manifest";

/** Four Phase 1 Registry adapter classes. */
export const registryAdapterKindSchema = z.enum([
  "aify-json",
  "mcp-registry",
  "skill-source",
  "direct-source",
]);
export type RegistryAdapterKind = z.infer<typeof registryAdapterKindSchema>;

/** Installable Registry Item kind (`theme` and `template` are reserved for Phase 2). */
export const registryItemKindSchema = z.enum([
  "plugin",
  "skill",
  "mcp-server",
  "theme",
  "template",
]);
export type RegistryItemKind = z.infer<typeof registryItemKindSchema>;

/** Lifecycle status reported by upstream Registries such as Official MCP Registry. */
export const registryItemLifecycleSchema = z.enum([
  "active",
  "deprecated",
  "deleted",
]);
export type RegistryItemLifecycle = z.infer<typeof registryItemLifecycleSchema>;

const REGISTRY_NAMESPACE_PATTERN = /^@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** Built-in read-only Registry preset namespaces that cannot be deleted or claimed by custom sources. */
export const BUILTIN_REGISTRY_PRESET_NAMESPACES = [
  "@skills",
  "@mcp",
  "@official",
] as const;

export type BuiltinRegistryPresetNamespace =
  (typeof BUILTIN_REGISTRY_PRESET_NAMESPACES)[number];

/** Whether `namespace` is a valid `@namespace` identifier (2-40 chars, lowercase). */
export function isValidRegistryNamespace(namespace: string): boolean {
  if (namespace.length < 2 || namespace.length > 40) {
    return false;
  }
  return (
    REGISTRY_NAMESPACE_PATTERN.test(namespace) && !namespace.includes("--")
  );
}

/** Whether `namespace` belongs to a built-in read-only Registry preset. */
export function isBuiltinRegistryNamespace(
  namespace: string
): namespace is BuiltinRegistryPresetNamespace {
  return (BUILTIN_REGISTRY_PRESET_NAMESPACES as readonly string[]).includes(
    namespace
  );
}

export const registryNamespaceSchema = z
  .string()
  .refine(
    isValidRegistryNamespace,
    'Registry namespace must match "@name" (lowercase letters, digits, single hyphens, 2-40 chars).'
  );

const GIT_COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/;

/** Whether `sha` is an exact lowercase 40-character Git commit SHA. */
export function isValidGitCommitSha(sha: string): boolean {
  return GIT_COMMIT_SHA_PATTERN.test(sha);
}

const FLOATING_PIN_TAGS = new Set([
  "latest",
  "@latest",
  "*",
  "x",
  "next",
  "canary",
  "alpha",
  "beta",
  "nightly",
  "head",
  "main",
  "master",
  "default",
]);

/** Whether a version or ref string is a forbidden floating tag at lock time. */
export function isFloatingVersionPin(raw: string): boolean {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "") {
    return true;
  }
  if (FLOATING_PIN_TAGS.has(normalized)) {
    return true;
  }
  return normalized.endsWith("@latest");
}

interface SemverCore {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly hasPrerelease: boolean;
}

const SEMVER_CORE_PATTERN =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function parseSemverCore(version: string): SemverCore | null {
  const match = SEMVER_CORE_PATTERN.exec(version.trim());
  if (!match) {
    return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    hasPrerelease: match[4] !== undefined,
  };
}

function normalizeExactSemver(raw: string): string | null {
  const trimmed = raw.trim().replace(/^v/, "");
  return isValidSemver(trimmed) ? trimmed : null;
}

function matchSingleComparator(version: string, token: string): boolean {
  const cleanVersion = normalizeExactSemver(version);
  if (cleanVersion === null) {
    return false;
  }
  const vCore = parseSemverCore(cleanVersion);
  if (!vCore) {
    return false;
  }

  const trimmed = token.trim();
  if (trimmed === "" || trimmed === "*" || trimmed.toLowerCase() === "x") {
    return !vCore.hasPrerelease;
  }

  // Wildcard forms: 1.x, 1.*, 1.2.x, 1.2.*
  const wildcardMinor = /^v?(\d+)\.(?:x|X|\*)(?:\.(?:x|X|\*))?$/.exec(trimmed);
  if (wildcardMinor) {
    return !vCore.hasPrerelease && vCore.major === Number(wildcardMinor[1]);
  }
  const wildcardPatch = /^v?(\d+)\.(\d+)\.(?:x|X|\*)$/.exec(trimmed);
  if (wildcardPatch) {
    return (
      !vCore.hasPrerelease &&
      vCore.major === Number(wildcardPatch[1]) &&
      vCore.minor === Number(wildcardPatch[2])
    );
  }

  if (trimmed.startsWith("^")) {
    const base = normalizeExactSemver(trimmed.slice(1));
    const bCore = base ? parseSemverCore(base) : null;
    if (!base || !bCore) {
      return false;
    }
    if (
      vCore.hasPrerelease &&
      !(
        vCore.major === bCore.major &&
        vCore.minor === bCore.minor &&
        vCore.patch === bCore.patch
      )
    ) {
      return false;
    }
    if (compareSemver(cleanVersion, base) < 0) {
      return false;
    }
    let upper: string;
    if (bCore.major > 0) {
      upper = `${bCore.major + 1}.0.0`;
    } else if (bCore.minor > 0) {
      upper = `0.${bCore.minor + 1}.0`;
    } else {
      upper = `0.0.${bCore.patch + 1}`;
    }
    return compareSemver(cleanVersion, upper) < 0;
  }

  if (trimmed.startsWith("~")) {
    const rawBase = trimmed.slice(1).trim().replace(/^v/, "");
    const partialMinor = /^(\d+)\.(\d+)$/.exec(rawBase);
    if (partialMinor) {
      const major = Number(partialMinor[1]);
      const minor = Number(partialMinor[2]);
      if (vCore.hasPrerelease) {
        return false;
      }
      return (
        compareSemver(cleanVersion, `${major}.${minor}.0`) >= 0 &&
        compareSemver(cleanVersion, `${major}.${minor + 1}.0`) < 0
      );
    }
    const base = normalizeExactSemver(rawBase);
    const bCore = base ? parseSemverCore(base) : null;
    if (!base || !bCore) {
      return false;
    }
    if (
      vCore.hasPrerelease &&
      !(
        vCore.major === bCore.major &&
        vCore.minor === bCore.minor &&
        vCore.patch === bCore.patch
      )
    ) {
      return false;
    }
    return (
      compareSemver(cleanVersion, base) >= 0 &&
      compareSemver(cleanVersion, `${bCore.major}.${bCore.minor + 1}.0`) < 0
    );
  }

  const opMatch = /^(>=|<=|>|<|=)(.+)$/.exec(trimmed);
  if (opMatch) {
    const [, op, rest] = opMatch;
    const target = rest ? normalizeExactSemver(rest) : null;
    if (!op || !target) {
      return false;
    }
    const cmp = compareSemver(cleanVersion, target);
    switch (op) {
      case ">=": {
        return cmp >= 0;
      }
      case "<=": {
        return cmp <= 0;
      }
      case ">": {
        return cmp > 0;
      }
      case "<": {
        return cmp < 0;
      }
      case "=": {
        return cmp === 0;
      }
      default: {
        return false;
      }
    }
  }

  const exact = normalizeExactSemver(trimmed);
  if (exact === null) {
    return false;
  }
  return compareSemver(cleanVersion, exact) === 0;
}

function isValidSingleComparator(token: string): boolean {
  const trimmed = token.trim();
  if (trimmed === "" || trimmed === "*" || trimmed.toLowerCase() === "x") {
    return false;
  }
  if (/^v?\d+\.(?:x|X|\*)(?:\.(?:x|X|\*))?$/.test(trimmed)) {
    return true;
  }
  if (/^v?\d+\.\d+\.(?:x|X|\*)$/.test(trimmed)) {
    return true;
  }
  if (trimmed.startsWith("^")) {
    return normalizeExactSemver(trimmed.slice(1)) !== null;
  }
  if (trimmed.startsWith("~")) {
    const rest = trimmed.slice(1).trim().replace(/^v/, "");
    return /^\d+\.\d+$/.test(rest) || normalizeExactSemver(rest) !== null;
  }
  const opMatch = /^(>=|<=|>|<|=)(.+)$/.exec(trimmed);
  if (opMatch) {
    return (
      opMatch[2] !== undefined && normalizeExactSemver(opMatch[2]) !== null
    );
  }
  return normalizeExactSemver(trimmed) !== null;
}

/** Whether `range` is a valid SemVer range expression (`^`, `~`, comparators, `||`, or exact). */
export function isValidSemverRange(range: string): boolean {
  const trimmed = range.trim();
  if (trimmed === "" || isFloatingVersionPin(trimmed)) {
    return false;
  }
  const branches = trimmed.split("||");
  return branches.every((branch) => {
    const parts = branch.trim().split(/\s+/).filter(Boolean);
    return parts.length > 0 && parts.every(isValidSingleComparator);
  });
}

/**
 * Evaluate whether exact SemVer `version` satisfies a SemVer `range`
 * (supports exact pins, `^`, `~`, `>=`/`<=`/`>`/`<`/`=`, `.x` wildcards, and `||`).
 */
export function satisfiesSemverRange(version: string, range: string): boolean {
  const cleanVersion = normalizeExactSemver(version);
  if (cleanVersion === null || !isValidSemverRange(range)) {
    return false;
  }
  const branches = range.trim().split("||");
  return branches.some((branch) => {
    const parts = branch.trim().split(/\s+/).filter(Boolean);
    return (
      parts.length > 0 &&
      parts.every((part) => matchSingleComparator(cleanVersion, part))
    );
  });
}

/** Return the highest SemVer string in `versions` satisfying every constraint in `ranges`. */
export function selectMaxSatisfyingVersion(
  versions: readonly string[],
  ranges: readonly string[]
): string | null {
  const matching = versions.filter(
    (v) =>
      normalizeExactSemver(v) !== null &&
      ranges.every((range) => satisfiesSemverRange(v, range))
  );
  if (matching.length === 0) {
    return null;
  }
  matching.sort((a, b) => compareSemver(b, a));
  return matching[0] ?? null;
}

/** Adapter-specific options stored in `plugin_registry_source.config_json`. */
export const registrySourceConfigSchema = z.object({
  skillMode: z.enum(["well-known", "github", "skills-sh"]).optional(),
  directMode: z.enum(["git", "local"]).optional(),
  branch: z.string().min(1).optional(),
  subpath: z.string().min(1).optional(),
  cacheTtlMs: z.number().int().positive().max(86_400_000).optional(),
});
export type RegistrySourceConfig = z.infer<typeof registrySourceConfigSchema>;

/** Public secret-transparent view of one configured Registry source. */
export const registrySourceRecordSchema = z.object({
  sourceId: z.string().min(1),
  namespace: registryNamespaceSchema,
  displayName: z.string().min(1),
  adapterKind: registryAdapterKindSchema,
  url: z.string(),
  enabled: z.boolean(),
  builtinPreset: z.boolean(),
  authHeaderNames: z.array(z.string()),
  hasAuthHeaders: z.boolean(),
  config: registrySourceConfigSchema,
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type RegistrySourceRecord = z.infer<typeof registrySourceRecordSchema>;

/** Official MCP Registry distribution types. */
export const mcpDistributionTypeSchema = z.enum([
  "remote",
  "npm",
  "pypi",
  "mcpb",
  "nuget",
  "cargo",
  "oci",
  "other",
]);
export type McpDistributionType = z.infer<typeof mcpDistributionTypeSchema>;

/** One distribution candidate offered for a standalone MCP Server. */
export const mcpDistributionOptionSchema = z.object({
  id: z.string().min(1),
  type: mcpDistributionTypeSchema,
  recommended: z.boolean(),
  supported: z.boolean(),
  unavailableReason: z.string().min(1).optional(),
  version: z.string().min(1).optional(),
  transportType: z.enum(["streamable-http", "sse", "stdio"]).optional(),
  url: z.string().min(1).optional(),
  identifier: z.string().min(1).optional(),
  runtimeHint: z.string().min(1).optional(),
  command: z.string().min(1).optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  inputs: z.record(z.string(), configFieldSpecSchema).optional(),
  sha256: z.string().min(1).optional(),
});
export type McpDistributionOption = z.infer<typeof mcpDistributionOptionSchema>;

/** Secret-transparent summary of one Registry Item returned by `discover()`. */
export const registryItemSummarySchema = z.object({
  canonicalId: z.string().min(1),
  namespace: registryNamespaceSchema,
  name: z.string().min(1),
  displayName: z.string().min(1).optional(),
  description: z.string().optional(),
  kind: registryItemKindSchema,
  latestVersion: z.string().min(1).optional(),
  status: registryItemLifecycleSchema.optional(),
  locator: z.string().min(1),
  installs: z.number().int().nonnegative().optional(),
  homepage: z.string().min(1).optional(),
  repository: z.string().min(1).optional(),
  distributions: z.array(mcpDistributionOptionSchema).optional(),
});
export type RegistryItemSummary = z.infer<typeof registryItemSummarySchema>;

/** Input query accepted by `RegistryAdapter.discover()`. */
export const discoverQuerySchema = z.object({
  query: z.string().optional(),
  kind: registryItemKindSchema.optional(),
  limit: z.number().int().positive().max(100).optional(),
  cursor: z.string().min(1).optional(),
  includeDeprecated: z.boolean().optional(),
  offlineOnly: z.boolean().optional(),
  refreshCache: z.boolean().optional(),
});
export type DiscoverQuery = z.infer<typeof discoverQuerySchema>;

/** One secret-transparent page returned by `RegistryAdapter.discover()`. */
export const discoverPageSchema = z.object({
  sourceNamespace: registryNamespaceSchema,
  adapterKind: registryAdapterKindSchema,
  items: z.array(registryItemSummarySchema),
  nextCursor: z.string().min(1).optional(),
  cachedAt: z.number().int().optional(),
  stale: z.boolean().optional(),
});
export type DiscoverPage = z.infer<typeof discoverPageSchema>;

/** Reference identifying one Registry Item for `resolve()` or `install()`. */
export const registryItemRefSchema = z.object({
  canonicalId: z.string().min(1).optional(),
  namespace: registryNamespaceSchema.optional(),
  name: z.string().min(1).optional(),
  kind: registryItemKindSchema.optional(),
  locator: z.string().min(1).optional(),
  directUrl: z.string().min(1).optional(),
  directLocalPath: z.string().min(1).optional(),
});
export type RegistryItemRef = z.infer<typeof registryItemRefSchema>;

/** Caller-supplied version, range, commit SHA, or MCP distribution request. */
export const requestedPinSchema = z.object({
  version: z.string().min(1).optional(),
  range: z.string().min(1).optional(),
  commitSha: z.string().min(1).optional(),
  ref: z.string().min(1).optional(),
  distribution: z.string().min(1).optional(),
});
export type RequestedPin = z.infer<typeof requestedPinSchema>;

/** Normalized descriptor stored inside a standalone `mcp-server` Install Revision. */
export const standaloneMcpDescriptorSchema = z.object({
  schemaVersion: z.literal(1),
  canonicalId: z.string().min(1),
  name: z.string().min(1),
  version: z.string().min(1),
  description: z.string().optional(),
  distributionId: z.string().min(1),
  distributionType: mcpDistributionTypeSchema,
  transport: pluginMcpServerSpecSchema,
  config: z.record(z.string(), configFieldSpecSchema).optional(),
});
export type StandaloneMcpDescriptor = z.infer<
  typeof standaloneMcpDescriptorSchema
>;

/** One node in an expanded `registryDependencies` install plan. */
export const installPlanNodeSchema = z.object({
  canonicalId: z.string().min(1),
  name: z.string().min(1),
  kind: installRecordKindSchema,
  action: z.enum(["install", "reuse"]),
  installedBy: installedBySchema,
  existingInstallId: z.string().min(1).optional(),
  pin: resolvedPinSchema,
  selectedDistribution: z.string().min(1).optional(),
  dependencies: z.array(z.string()),
  skills: z.array(z.string()),
  mcpServers: z.array(
    z.object({
      serverKey: z.string().min(1),
      runtimeName: z.string().min(1),
      transportType: z.enum(["stdio", "http", "sse"]),
      command: z.string().optional(),
      url: z.string().optional(),
      nameConflict: z.boolean().optional(),
      suggestedRuntimeName: z.string().min(1).optional(),
    })
  ),
  hooks: z.array(
    z.object({
      event: pluginHookEventSchema,
      id: z.string().optional(),
      command: z.string().min(1),
      onError: z.enum(["continue", "deny"]).optional(),
    })
  ),
  requiredConfigKeys: z.array(z.string()),
});
export type InstallPlanNode = z.infer<typeof installPlanNodeSchema>;

/** Full aggregated confirmation sheet produced before executing a Registry install. */
export const installPlanPreviewSchema = z.object({
  rootCanonicalId: z.string().min(1),
  nodes: z.array(installPlanNodeSchema),
  aggregated: z.object({
    skills: z.array(z.string()),
    mcpServers: z.array(
      z.object({
        canonicalId: z.string().min(1),
        serverKey: z.string().min(1),
        runtimeName: z.string().min(1),
        transportType: z.enum(["stdio", "http", "sse"]),
        command: z.string().optional(),
        url: z.string().optional(),
        nameConflict: z.boolean().optional(),
        suggestedRuntimeName: z.string().min(1).optional(),
      })
    ),
    hooks: z.array(
      z.object({
        canonicalId: z.string().min(1),
        event: pluginHookEventSchema,
        id: z.string().optional(),
        command: z.string().min(1),
        onError: z.enum(["continue", "deny"]).optional(),
      })
    ),
    requiredConfigKeys: z.array(
      z.object({
        canonicalId: z.string().min(1),
        key: z.string().min(1),
      })
    ),
  }),
});
export type InstallPlanPreview = z.infer<typeof installPlanPreviewSchema>;

/** Reference-counted uninstall preview reporting blocking dependents and orphan dependency candidates. */
export const uninstallPlanPreviewSchema = z.object({
  installId: z.string().min(1),
  canonicalId: z.string().min(1),
  blockedBy: z.array(
    z.object({
      installId: z.string().min(1),
      canonicalId: z.string().min(1),
    })
  ),
  cleanupCandidates: z.array(
    z.object({
      installId: z.string().min(1),
      canonicalId: z.string().min(1),
      kind: installRecordKindSchema,
    })
  ),
});
export type UninstallPlanPreview = z.infer<typeof uninstallPlanPreviewSchema>;
