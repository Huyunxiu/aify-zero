import { z } from "zod";

import {
  capabilityScopeSchema,
  configFieldSpecSchema,
  configFieldValueSchema,
  isPackageRelativePath,
} from "./plugin-manifest";
import type { CapabilityScope } from "./plugin-manifest";

/** Canonical `scopeId` for the Operator global Capability Scope. */
export const OPERATOR_SCOPE_ID = "operator";

/** Reference to one concrete Capability Scope instance. */
export const capabilityScopeRefSchema = z.discriminatedUnion("scope", [
  z.object({
    scope: z.literal("operator"),
    scopeId: z.literal(OPERATOR_SCOPE_ID).default(OPERATOR_SCOPE_ID),
  }),
  z.object({
    scope: z.literal("bot"),
    scopeId: z.string().trim().min(1),
  }),
  z.object({
    scope: z.literal("project"),
    scopeId: z.string().trim().min(1),
  }),
]);
export type CapabilityScopeRef = z.infer<typeof capabilityScopeRefSchema>;

/** Valid local environment variable name pattern (`UPPER_SNAKE_CASE`). */
export const MANAGED_SECRET_ENV_NAME_PATTERN = /^[A-Z_][A-Z0-9_]*$/;

const FORBIDDEN_HOST_ENV_PREFIXES = ["AIFY_"];
const FORBIDDEN_HOST_ENV_EXACT = new Set([
  "BETTER_AUTH_SECRET",
  "DATABASE_URL",
]);

/**
 * Whether an environment variable name belongs to host internals and must be
 * rejected from Managed Secret bindings and Registry auth headers.
 *
 * Single authority shared by `SecretManager` and `registry-auth`.
 */
export function isForbiddenHostEnvVar(name: string): boolean {
  if (FORBIDDEN_HOST_ENV_EXACT.has(name)) {
    return true;
  }
  return FORBIDDEN_HOST_ENV_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/** Whether `rawUrl` uses `https://` or a loopback `http://` host (`localhost`, `127.0.0.1`, `[::1]`). */
export function isSafeSecretTransportUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol === "https:") {
    return true;
  }
  if (parsed.protocol !== "http:") {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]"
  );
}

/** Masked Managed Secret status returned over the API (plaintext never leaves the server). */
export const managedSecretStatusSchema = z.object({
  configured: z.boolean(),
  mode: z.enum(["encrypted", "env", "unset"]),
  envVarName: z.string().min(1).optional(),
  sourceScope: capabilityScopeSchema.optional(),
  inheritedFrom: capabilityScopeSchema.optional(),
  blockedByUrlOverride: z.boolean().optional(),
  overridingUrlKeys: z.array(z.string()).optional(),
});
export type ManagedSecretStatus = z.infer<typeof managedSecretStatusSchema>;

/** Where a non-secret config field's effective value came from. */
export const configValueOriginSchema = z.enum([
  "default",
  "operator",
  "bot",
  "project-repo",
  "project-local",
  "unset",
]);
export type ConfigValueOrigin = z.infer<typeof configValueOriginSchema>;

/** Safe scoped view of one config or Managed Secret field. */
export const scopedConfigFieldViewSchema = z.object({
  key: z.string().min(1),
  spec: configFieldSpecSchema,
  deprecated: z.boolean(),
  /** Present only for non-secret fields; omitted when `spec.secret === true`. */
  effectiveValue: configFieldValueSchema.optional(),
  /** Present only for non-secret fields set directly at the queried scope. */
  localValue: configFieldValueSchema.optional(),
  valueOrigin: configValueOriginSchema,
  /** Present only when `spec.secret === true`. */
  secretStatus: managedSecretStatusSchema.optional(),
});
export type ScopedConfigFieldView = z.infer<typeof scopedConfigFieldViewSchema>;

/** Per-component configuration readiness state. */
export const componentConfigHealthSchema = z.object({
  componentType: z.enum(["mcp", "hook"]),
  componentKey: z.string().min(1),
  state: z.enum(["ready", "needs-config", "needs-config-blocking"]),
  missingKeys: z.array(z.string()),
  blockedSecretKeys: z.array(z.string()),
  reason: z.string().optional(),
});
export type ComponentConfigHealth = z.infer<typeof componentConfigHealthSchema>;

/** Summary of URL-override secret inheritance circuit breaker state at one scope. */
export const urlSecretCircuitBreakerSchema = z.object({
  active: z.boolean(),
  confirmed: z.boolean(),
  overridingScope: capabilityScopeSchema.optional(),
  overridingKeys: z.array(z.string()),
  urlFingerprint: z.string().optional(),
});
export type UrlSecretCircuitBreaker = z.infer<
  typeof urlSecretCircuitBreakerSchema
>;

/** Safe view of one Plugin's configuration and Managed Secrets at a target scope. */
export const pluginScopedConfigViewSchema = z.object({
  canonicalId: z.string().min(1),
  scope: capabilityScopeSchema,
  scopeId: z.string().min(1),
  fields: z.array(scopedConfigFieldViewSchema),
  urlCircuitBreaker: urlSecretCircuitBreakerSchema,
  componentHealth: z.array(componentConfigHealthSchema),
  warnings: z.array(z.string()),
});
export type PluginScopedConfigView = z.infer<
  typeof pluginScopedConfigViewSchema
>;

/** One item declared in `primaryDir/.aify-zero/plugins.json`. */
export const projectPluginManifestItemSchema = z.union([
  z.string().trim().min(1),
  z
    .object({
      id: z.string().trim().min(1),
      version: z.string().trim().min(1).optional(),
      registry: z.string().trim().min(1).optional(),
    })
    .strict(),
]);
export type ProjectPluginManifestItem = z.infer<
  typeof projectPluginManifestItemSchema
>;

const trimmedUrlSchema = z.string().trim().pipe(z.url());

/** Project-local static JSON Registry entry inside `.aify-zero/plugins.json`. */
export const projectLocalRegistrySpecSchema = z.union([
  trimmedUrlSchema,
  z
    .object({
      url: trimmedUrlSchema,
      displayName: z.string().trim().min(1).optional(),
    })
    .strict(),
]);
export type ProjectLocalRegistrySpec = z.infer<
  typeof projectLocalRegistrySpecSchema
>;

/** Schema for repository-shared `primaryDir/.aify-zero/plugins.json`. */
export const projectPluginsManifestSchema = z
  .object({
    items: z.array(projectPluginManifestItemSchema).default([]),
    config: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
    registries: z.record(z.string(), projectLocalRegistrySpecSchema).optional(),
  })
  .strict();
export type ProjectPluginsManifest = z.infer<
  typeof projectPluginsManifestSchema
>;

/** Normalized item parsed from `.aify-zero/plugins.json`. */
export interface NormalizedProjectPluginItem {
  readonly kind: "external" | "repo-local";
  /** External `canonicalId` or `./` relative path inside `primaryDir`. */
  readonly id: string;
  readonly version?: string;
  readonly registry?: string;
}

/** Normalize raw `items` entries from `.aify-zero/plugins.json`. */
export function normalizeProjectPluginItems(
  items: readonly ProjectPluginManifestItem[]
): NormalizedProjectPluginItem[] {
  return items.map((entry) => {
    const raw =
      typeof entry === "string"
        ? { id: entry }
        : {
            id: entry.id,
            ...(entry.version === undefined ? {} : { version: entry.version }),
            ...(entry.registry === undefined
              ? {}
              : { registry: entry.registry }),
          };
    const isRepoLocal =
      raw.id.startsWith("./") ||
      raw.id.startsWith("../") ||
      raw.id.startsWith("/") ||
      raw.id.includes("\\");
    return {
      kind: isRepoLocal ? "repo-local" : "external",
      ...raw,
    };
  });
}

/** Whether a repo-local plugin path in `.aify-zero/plugins.json` uses a safe `./` prefix. */
export function isValidRepoLocalPluginRef(ref: string): boolean {
  return isPackageRelativePath(ref);
}

/** Persisted Workspace Trust state for one Project `primaryDir`. */
export const workspaceTrustStateSchema = z.enum([
  "untrusted",
  "trusted",
  "safe-mode",
]);
export type WorkspaceTrustState = z.infer<typeof workspaceTrustStateSchema>;

/** One config override entry highlighted in the Workspace Trust review summary. */
export const workspaceTrustConfigOverrideSchema = z.object({
  canonicalId: z.string().min(1),
  key: z.string().min(1),
  isUrlField: z.boolean(),
  ignoredSecret: z.boolean(),
});
export type WorkspaceTrustConfigOverride = z.infer<
  typeof workspaceTrustConfigOverrideSchema
>;

/** Structured review summary shown in the Workspace Trust modal and persisted on approval. */
export const workspaceTrustReviewSummarySchema = z.object({
  externalItems: z.array(
    z.object({
      canonicalId: z.string().min(1),
      version: z.string().min(1).optional(),
      installed: z.boolean(),
      globallyDisabled: z.boolean(),
    })
  ),
  repoLocalPlugins: z.array(
    z.object({
      relativePath: z.string().min(1),
      canonicalId: z.string().min(1),
      name: z.string().min(1),
      dirDigest: z.string().min(1),
    })
  ),
  customRegistries: z.array(
    z.object({
      namespace: z.string().min(1),
      url: z.string().min(1),
      host: z.string().min(1),
      accepted: z.boolean(),
      reason: z.string().optional(),
    })
  ),
  configOverrides: z.array(workspaceTrustConfigOverrideSchema),
  warnings: z.array(z.string()),
});
export type WorkspaceTrustReviewSummary = z.infer<
  typeof workspaceTrustReviewSummarySchema
>;

/** Full Workspace Trust inspection result for one Project. */
export const workspaceTrustStatusSchema = z.object({
  projectId: z.string().min(1),
  primaryDir: z.string().min(1),
  hasManifest: z.boolean(),
  requiresTrust: z.boolean(),
  state: workspaceTrustStateSchema,
  effectiveState: z.enum([
    "not-required",
    "untrusted",
    "trusted",
    "stale-fingerprint",
    "safe-mode",
  ]),
  currentFingerprint: z.string().nullable(),
  approvedFingerprint: z.string().nullable(),
  summary: workspaceTrustReviewSummarySchema,
});
export type WorkspaceTrustStatus = z.infer<typeof workspaceTrustStatusSchema>;

/** Local-only Project bindings to host Install Records (no repository edits). */
export const projectPluginsConfigSchema = z
  .object({
    installIds: z.array(z.string().min(1)),
    disabledInstallIds: z.array(z.string().min(1)),
  })
  .strict();
export type ProjectPluginsConfig = z.infer<typeof projectPluginsConfigSchema>;

export const DEFAULT_PROJECT_PLUGINS_CONFIG: ProjectPluginsConfig = {
  installIds: [],
  disabledInstallIds: [],
};

/** Helper to normalize `(scope, scopeId)` pairs so Operator scope always uses `"operator"`. */
export function normalizeScopeRef(
  scope: CapabilityScope,
  scopeId?: string
): CapabilityScopeRef {
  if (scope === "operator") {
    return { scope: "operator", scopeId: OPERATOR_SCOPE_ID };
  }
  const trimmed = scopeId?.trim() ?? "";
  if (trimmed === "") {
    throw new Error(
      `Capability Scope "${scope}" requires a non-empty scopeId.`
    );
  }
  return { scope, scopeId: trimmed };
}
