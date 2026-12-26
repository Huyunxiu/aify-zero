import { z } from "zod";

/** Highest `manifestVersion` supported by this host build. */
export const SUPPORTED_PLUGIN_MANIFEST_VERSION = 1;

/** Fallback host version when a caller does not pass an explicit build version. */
export const DEFAULT_HOST_VERSION = "0.0.1";

/** Environment variable that carries the host application version into the API server. */
export const HOST_VERSION_ENV = "AIFY_HOST_VERSION";

/** Four-value attribution of a capability at runtime and on the Capabilities Page. */
export const capabilityOriginSchema = z.enum([
  "builtin",
  "host",
  "registry",
  "plugin",
]);
export type CapabilityOrigin = z.infer<typeof capabilityOriginSchema>;

/** Three-tier activation and configuration hierarchy for Plugins and Registry Items. */
export const capabilityScopeSchema = z.enum(["operator", "bot", "project"]);
export type CapabilityScope = z.infer<typeof capabilityScopeSchema>;

/** Installable kind stored on an Install Record. `"theme"` is reserved for Phase 2. */
export const installRecordKindSchema = z.enum([
  "plugin",
  "skill",
  "mcp-server",
  "theme",
]);
export type InstallRecordKind = z.infer<typeof installRecordKindSchema>;

/** Source manifest format recorded on an Install Record. */
export const installRecordFormatSchema = z.enum([
  "aify-native",
  "agent-plugins",
  "standalone",
]);
export type InstallRecordFormat = z.infer<typeof installRecordFormatSchema>;

/** How an Install Record stores package files on disk. */
export const installModeSchema = z.enum([
  "managed-copy",
  "local-link",
  "builtin",
]);
export type InstallMode = z.infer<typeof installModeSchema>;

/** Who requested the install, used for reference-counted dependency cleanup. */
export const installedBySchema = z.enum(["operator", "dependency"]);
export type InstalledBy = z.infer<typeof installedBySchema>;

/** Health state of an Install Record. */
export const installRecordStatusSchema = z.enum([
  "active",
  "quarantined",
  "broken",
]);
export type InstallRecordStatus = z.infer<typeof installRecordStatusSchema>;

/** Registry or local locator metadata stored on an Install Record. */
export const artifactSourceSchema = z.object({
  kind: z.enum(["local", "registry", "git", "builtin"]),
  locator: z.string().min(1),
  registryNamespace: z.string().min(1).optional(),
  distribution: z.string().min(1).optional(),
});
export type ArtifactSource = z.infer<typeof artifactSourceSchema>;

/** Immutable version and integrity digest pinned at install time. */
export const resolvedPinSchema = z.object({
  version: z.string().min(1).optional(),
  commitSha: z.string().min(1).optional(),
  treeSha: z.string().min(1).optional(),
  integrity: z.string().min(1).optional(),
});
export type ResolvedPin = z.infer<typeof resolvedPinSchema>;

/**
 * Host-managed ledger row for one installed Plugin or standalone Registry Item.
 *
 * Aligns with the `plugin_install_record` table in `@workspace/db`.
 */
export const installRecordSchema = z.object({
  installId: z.string().min(1),
  canonicalId: z.string().min(1),
  kind: installRecordKindSchema,
  format: installRecordFormatSchema,
  source: artifactSourceSchema,
  previousSource: artifactSourceSchema.nullable().optional(),
  pin: resolvedPinSchema,
  previousPin: resolvedPinSchema.nullable().optional(),
  activeRevision: z.string().min(1),
  previousRevision: z.string().min(1).nullable(),
  installMode: installModeSchema,
  localPath: z.string().min(1).nullable(),
  runtimeName: z.string().min(1).nullable(),
  enabled: z.boolean(),
  defaultForAllBots: z.boolean(),
  disabledComponents: z.array(z.string()),
  installedBy: installedBySchema,
  dependents: z.array(z.string()),
  status: installRecordStatusSchema,
  errorSummary: z.string().nullable(),
  installedAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type InstallRecord = z.infer<typeof installRecordSchema>;

const PLUGIN_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;

/**
 * Validate a Plugin package name.
 *
 * Must be 1-64 characters matching `/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/`
 * without consecutive `--` or `..` sequences.
 */
export function isValidPluginName(name: string): boolean {
  if (name.length < 1 || name.length > 64) {
    return false;
  }
  if (!PLUGIN_NAME_PATTERN.test(name)) {
    return false;
  }
  return !name.includes("--") && !name.includes("..");
}

/**
 * Whether a manifest file reference uses a strict `./` package-relative prefix
 * without null bytes, backslashes, or upward `..` traversal segments.
 */
export function isPackageRelativePath(ref: string): boolean {
  if (!ref.startsWith("./") || ref.includes("\0") || ref.includes("\\")) {
    return false;
  }
  let depth = 0;
  for (const segment of ref.slice(2).split("/")) {
    if (segment === "" || segment === ".") {
      continue;
    }
    if (segment === "..") {
      depth -= 1;
      if (depth < 0) {
        return false;
      }
      continue;
    }
    depth += 1;
  }
  return true;
}

const packageRelativePathSchema = z
  .string()
  .min(2)
  .refine(
    isPackageRelativePath,
    'Package-relative reference must start with "./" and stay inside the package root.'
  );

const uiEntryReferenceSchema = z
  .string()
  .min(2)
  .refine(
    (value) => value.startsWith("ui://") || isPackageRelativePath(value),
    'UI entry must be a "ui://" URI or a contained "./" package-relative path.'
  );

const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
}

function parseSemver(version: string): ParsedSemver | null {
  const match = SEMVER_PATTERN.exec(version.trim());
  if (!match) {
    return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

/** Whether `version` is a valid SemVer 2.0.0 string. */
export function isValidSemver(version: string): boolean {
  return parseSemver(version) !== null;
}

/**
 * Compare two SemVer 2.0.0 strings per precedence rules (ASCII order for prerelease).
 *
 * Returns a negative number when `a < b`, `0` when equal, and a positive
 * number when `a > b`. Throws when either argument is not valid SemVer.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    throw new Error(`Invalid SemVer comparison: "${a}" vs "${b}".`);
  }
  if (pa.major !== pb.major) {
    return pa.major - pb.major;
  }
  if (pa.minor !== pb.minor) {
    return pa.minor - pb.minor;
  }
  if (pa.patch !== pb.patch) {
    return pa.patch - pb.patch;
  }
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) {
    return 0;
  }
  if (pa.prerelease.length === 0) {
    return 1;
  }
  if (pb.prerelease.length === 0) {
    return -1;
  }
  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const idA = pa.prerelease[i];
    const idB = pb.prerelease[i];
    if (idA === undefined) {
      return -1;
    }
    if (idB === undefined) {
      return 1;
    }
    const numA = /^\d+$/.test(idA);
    const numB = /^\d+$/.test(idB);
    if (numA && numB) {
      const diff = Number(idA) - Number(idB);
      if (diff !== 0) {
        return diff;
      }
      continue;
    }
    if (numA !== numB) {
      return numA ? -1 : 1;
    }
    if (idA !== idB) {
      return idA < idB ? -1 : 1;
    }
  }
  return 0;
}

/** Allowed non-secret flat config values in Phase 1. */
export const configFieldValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
]);
export type ConfigFieldValue = z.infer<typeof configFieldValueSchema>;

/**
 * Single authority validating one non-secret configuration value against its
 * flat `ConfigFieldSpec` (used both by manifest schema defaults and host writes).
 */
export function validateConfigFieldValue(
  spec: {
    readonly type: "string" | "number" | "boolean" | "enum" | "string[]";
    readonly values?: readonly string[];
    readonly secret?: boolean;
    readonly format?: "url" | "path" | "directory";
  },
  value: unknown
):
  | { readonly ok: true; readonly value: ConfigFieldValue }
  | { readonly ok: false; readonly message: string } {
  if (spec.secret === true) {
    return {
      ok: false,
      message:
        "A Managed Secret field must be stored through Managed Secret endpoints, not plain config.",
    };
  }

  switch (spec.type) {
    case "string": {
      if (typeof value !== "string") {
        return { ok: false, message: "Expected a string value." };
      }
      if (value.includes("\0")) {
        return {
          ok: false,
          message: "String value must not contain null bytes.",
        };
      }
      if (spec.format === "url") {
        try {
          const parsed = new URL(value);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return {
              ok: false,
              message: 'URL config field must use "http://" or "https://".',
            };
          }
        } catch {
          return {
            ok: false,
            message: "URL config field must be a valid URL.",
          };
        }
      }
      return { ok: true, value };
    }
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return { ok: false, message: "Expected a finite number value." };
      }
      return { ok: true, value };
    }
    case "boolean": {
      if (typeof value !== "boolean") {
        return { ok: false, message: "Expected a boolean value." };
      }
      return { ok: true, value };
    }
    case "enum": {
      if (typeof value !== "string" || !spec.values?.includes(value)) {
        return {
          ok: false,
          message: `Value must be one of: ${(spec.values ?? []).join(", ")}.`,
        };
      }
      return { ok: true, value };
    }
    case "string[]": {
      if (
        !Array.isArray(value) ||
        !value.every(
          (entry) => typeof entry === "string" && !entry.includes("\0")
        )
      ) {
        return { ok: false, message: "Expected an array of strings." };
      }
      return { ok: true, value: [...value] };
    }
    default: {
      const unreachable: never = spec.type;
      return {
        ok: false,
        message: `Unsupported config field type "${String(unreachable)}".`,
      };
    }
  }
}

/** Flat declarative configuration field specification shared by plugins and MCP inputs. */
export const configFieldSpecSchema = z
  .object({
    type: z.enum(["string", "number", "boolean", "enum", "string[]"]),
    values: z.array(z.string().min(1)).min(1).optional(),
    secret: z.boolean().optional(),
    title: z.string().min(1).optional(),
    description: z.string().optional(),
    default: configFieldValueSchema.optional(),
    required: z.boolean().optional(),
    format: z.enum(["url", "path", "directory"]).optional(),
  })
  .superRefine((field, ctx) => {
    if (field.type === "enum" && (!field.values || field.values.length === 0)) {
      ctx.addIssue({
        code: "custom",
        message: 'Enum config field requires a non-empty "values" list.',
        path: ["values"],
      });
    }
    if (field.default !== undefined) {
      if (field.secret === true) {
        ctx.addIssue({
          code: "custom",
          message:
            'A Managed Secret field must not declare a plaintext "default" value.',
          path: ["default"],
        });
        return;
      }
      const checked = validateConfigFieldValue(field, field.default);
      if (!checked.ok) {
        ctx.addIssue({
          code: "custom",
          message: checked.message,
          path: ["default"],
        });
      }
    }
  });
export type ConfigFieldSpec = z.infer<typeof configFieldSpecSchema>;

/** Plugin author contact metadata. */
export const pluginAuthorSchema = z.object({
  name: z.string().min(1),
  email: z.string().min(1).optional(),
  url: z.string().min(1).optional(),
});
export type PluginAuthor = z.infer<typeof pluginAuthorSchema>;

/** Declarative MCP Server entry inside a Plugin Manifest or `mcp.json`. */
export const pluginMcpServerSpecSchema = z
  .object({
    type: z.enum(["stdio", "http", "sse", "streamable-http"]).optional(),
    command: z.string().min(1).optional(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    cwd: z.string().min(1).optional(),
    url: z.string().min(1).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    auth: z.object({ type: z.enum(["none", "headers", "oauth"]) }).optional(),
    exposure: z.enum(["direct", "deferred"]).optional(),
    autoApprove: z.boolean().optional(),
    description: z.string().optional(),
  })
  .superRefine((spec, ctx) => {
    const hasCommand = spec.command !== undefined;
    const hasUrl = spec.url !== undefined;
    if (hasCommand === hasUrl) {
      ctx.addIssue({
        code: "custom",
        message:
          'MCP server specification must declare either "command" (stdio) or "url" (remote), not both.',
      });
    }
    if (spec.type === "stdio" && !hasCommand) {
      ctx.addIssue({
        code: "custom",
        message: 'Stdio MCP server requires a "command".',
        path: ["command"],
      });
    }
    if (
      (spec.type === "http" ||
        spec.type === "sse" ||
        spec.type === "streamable-http") &&
      !hasUrl
    ) {
      ctx.addIssue({
        code: "custom",
        message: 'Remote MCP server requires a "url".',
        path: ["url"],
      });
    }
  });
export type PluginMcpServerSpec = z.infer<typeof pluginMcpServerSpecSchema>;

/** Five lifecycle events bridged by `PluginHookExtension`. */
export const pluginHookEventSchema = z.enum([
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "Stop",
]);
export type PluginHookEvent = z.infer<typeof pluginHookEventSchema>;

/** Optional declarative matcher evaluated by the host before spawning a native Plugin Hook. */
export const pluginHookMatcherSchema = z.union([
  z.string().min(1),
  z.object({
    toolProfile: z.string().min(1).optional(),
    toolName: z.string().min(1).optional(),
  }),
]);
export type PluginHookMatcher = z.infer<typeof pluginHookMatcherSchema>;

/** One subprocess hook handler declared by a Plugin. */
export const pluginHookHandlerSpecSchema = z.object({
  id: z.string().min(1).optional(),
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  cwd: z.string().min(1).optional(),
  timeoutMs: z.number().int().positive().max(120_000).optional(),
  matcher: pluginHookMatcherSchema.optional(),
  onError: z.enum(["continue", "deny"]).optional(),
});
export type PluginHookHandlerSpec = z.infer<typeof pluginHookHandlerSpecSchema>;

/** Normalized Plugin Hook map keyed by lifecycle event name. */
export const pluginHooksSpecSchema = z.object({
  SessionStart: z.array(pluginHookHandlerSpecSchema).optional(),
  UserPromptSubmit: z.array(pluginHookHandlerSpecSchema).optional(),
  PreToolUse: z.array(pluginHookHandlerSpecSchema).optional(),
  PostToolUse: z.array(pluginHookHandlerSpecSchema).optional(),
  Stop: z.array(pluginHookHandlerSpecSchema).optional(),
});
export type PluginHooksSpec = z.infer<typeof pluginHooksSpecSchema>;

/** Count total Plugin Hook handlers across all five lifecycle events. */
export function countPluginHooks(hooks: PluginHooksSpec): number {
  return Object.values(hooks).reduce(
    (sum, handlers) => sum + (handlers?.length ?? 0),
    0
  );
}

/** Phase 2 reserved external Theme declaration. */
export const themeDeclarationSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().min(1),
  modes: z.array(z.enum(["light", "dark"])).min(1),
  file: packageRelativePathSchema,
  syntax: z
    .object({
      light: z.string().min(1).optional(),
      dark: z.string().min(1).optional(),
    })
    .optional(),
});
export type ThemeDeclaration = z.infer<typeof themeDeclarationSchema>;

/** Two-tier sandbox trust level declared by a Plugin View. */
export const pluginViewTrustSchema = z.enum(["plugin", "untrusted-content"]);
export type PluginViewTrust = z.infer<typeof pluginViewTrustSchema>;

/** Structured CSP domain allowlists declared on a Plugin View. */
export const pluginViewCspSchema = z
  .object({
    connectDomains: z.array(z.string().min(1)).optional(),
    resourceDomains: z.array(z.string().min(1)).optional(),
    frameDomains: z.array(z.string().min(1)).optional(),
  })
  .loose();
export type PluginViewCsp = z.infer<typeof pluginViewCspSchema>;

/** In-transcript tool card Plugin View declaration. */
export const toolViewDeclarationSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  server: z.string().min(1),
  tools: z.array(z.string().min(1)).min(1),
  entry: uiEntryReferenceSchema,
  trust: pluginViewTrustSchema.optional(),
  allowedTools: z.array(z.string().min(1)).optional(),
  csp: pluginViewCspSchema.optional(),
  permissions: z.array(z.string().min(1)).optional(),
  prefersBorder: z.boolean().optional(),
});
export type ToolViewDeclaration = z.infer<typeof toolViewDeclarationSchema>;

const pluginSurfaceViewSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  icon: z.string().min(1).optional(),
  server: z.string().min(1).optional(),
  entry: uiEntryReferenceSchema,
  trust: pluginViewTrustSchema.optional(),
  allowedTools: z.array(z.string().min(1)).optional(),
  csp: pluginViewCspSchema.optional(),
  permissions: z.array(z.string().min(1)).optional(),
});

/** Session Panel tab Plugin View declaration. */
export const panelTabDeclarationSchema = pluginSurfaceViewSchema;
export type PanelTabDeclaration = z.infer<typeof panelTabDeclarationSchema>;

/** Standalone main-pane page Plugin View declaration. */
export const pageDeclarationSchema = pluginSurfaceViewSchema;
export type PageDeclaration = z.infer<typeof pageDeclarationSchema>;

/** Reserved custom file viewer declaration matching extensions and MIME types. */
export const fileViewerDeclarationSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  extensions: z
    .array(
      z
        .string()
        .min(2)
        .refine(
          (ext) =>
            ext.startsWith(".") && !ext.includes("/") && !ext.includes("\\"),
          'File viewer extension must start with "." and contain no path separators.'
        )
    )
    .min(1),
  mediaTypes: z.array(z.string().min(1)).optional(),
  entry: uiEntryReferenceSchema,
  trust: pluginViewTrustSchema.optional(),
  csp: pluginViewCspSchema.optional(),
  permissions: z.array(z.string().min(1)).optional(),
});
export type FileViewerDeclaration = z.infer<typeof fileViewerDeclarationSchema>;

/** UI slot declarations on a Plugin Manifest. */
export const pluginUiSpecSchema = z.object({
  toolViews: z.array(toolViewDeclarationSchema).optional(),
  panelTabs: z.array(panelTabDeclarationSchema).optional(),
  pages: z.array(pageDeclarationSchema).optional(),
  fileViewers: z.array(fileViewerDeclarationSchema).optional(),
});
export type PluginUiSpec = z.infer<typeof pluginUiSpecSchema>;

const templateEntrySchema = z.union([
  packageRelativePathSchema,
  z
    .record(z.string(), z.unknown())
    .refine(
      (obj) =>
        obj.avatar === undefined ||
        (typeof obj.avatar === "string" && isPackageRelativePath(obj.avatar)),
      'Template avatar must be a contained "./" package-relative path.'
    ),
]);

/** Phase 2 reserved Bot Template and Automation Template declarations. */
export const pluginTemplatesSpecSchema = z.object({
  bots: z.array(templateEntrySchema).optional(),
  automations: z.array(templateEntrySchema).optional(),
});
export type PluginTemplatesSpec = z.infer<typeof pluginTemplatesSpecSchema>;

const pluginNameFieldSchema = z
  .string()
  .refine(
    isValidPluginName,
    'Plugin name must be 1-64 lowercase characters matching /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/ without "--" or "..".'
  );

const pluginVersionFieldSchema = z
  .string()
  .refine(isValidSemver, "Plugin version must be valid SemVer.");

const skillsFieldSchema = z.union([
  packageRelativePathSchema,
  z.array(packageRelativePathSchema),
]);

const KNOWN_AIFY_MANIFEST_V1_KEYS = new Set([
  "$schema",
  "manifestVersion",
  "name",
  "version",
  "displayName",
  "description",
  "author",
  "license",
  "homepage",
  "repository",
  "keywords",
  "minHostVersion",
  "skills",
  "mcp",
  "hooks",
  "config",
  "registryDependencies",
  "themes",
  "ui",
  "templates",
  "hostModules",
]);

/** Unified internal Plugin Manifest (`manifestVersion: 1`). */
export const pluginManifestSchema = z.object({
  manifestVersion: z.literal(1),
  name: pluginNameFieldSchema,
  version: pluginVersionFieldSchema,
  displayName: z.string().min(1).optional(),
  description: z.string().optional(),
  author: pluginAuthorSchema.optional(),
  license: z.string().min(1).optional(),
  homepage: z.string().min(1).optional(),
  repository: z.string().min(1).optional(),
  keywords: z.array(z.string().min(1)).optional(),
  minHostVersion: z
    .string()
    .refine(isValidSemver, "minHostVersion must be valid SemVer.")
    .optional(),
  skills: skillsFieldSchema.optional(),
  mcp: z
    .union([
      packageRelativePathSchema,
      z.record(z.string(), pluginMcpServerSpecSchema),
    ])
    .optional(),
  hooks: z.union([packageRelativePathSchema, pluginHooksSpecSchema]).optional(),
  config: z.record(z.string(), configFieldSpecSchema).optional(),
  registryDependencies: z.record(z.string(), z.string().min(1)).optional(),
  themes: z.array(themeDeclarationSchema).optional(),
  ui: pluginUiSpecSchema.optional(),
  templates: pluginTemplatesSpecSchema.optional(),
  hostModules: z.unknown().optional(),
});
export type PluginManifest = z.infer<typeof pluginManifestSchema>;

const pluginManifestLenientComponentsSchema = pluginManifestSchema.extend({
  mcp: z
    .union([packageRelativePathSchema, z.record(z.string(), z.unknown())])
    .optional(),
  hooks: z
    .union([packageRelativePathSchema, z.record(z.string(), z.unknown())])
    .optional(),
});

export type ManifestValidationErrorCode =
  | "INVALID_MANIFEST_OBJECT"
  | "UNSUPPORTED_MANIFEST_VERSION"
  | "UNSUPPORTED_SCHEMA_VERSION"
  | "HOST_VERSION_TOO_LOW"
  | "SCHEMA_VALIDATION_FAILED";

export interface ManifestValidationError {
  readonly code: ManifestValidationErrorCode;
  readonly message: string;
  readonly path?: string;
}

export type ManifestWarningCode =
  | "UNKNOWN_TOP_LEVEL_KEY"
  | "RESERVED_HOST_MODULES_SKIPPED"
  | "PHASE2_CAPABILITY_RESERVED";

export interface ManifestWarning {
  readonly code: ManifestWarningCode;
  readonly message: string;
  readonly key?: string;
}

export interface ValidateManifestOptions {
  /** Current Aify Zero host SemVer used to check `minHostVersion`. */
  readonly currentHostVersion?: string;
  /**
   * Defer per-entry validation of inline `mcp` and `hooks` objects so the
   * runtime loader can isolate malformed sibling components instead of
   * rejecting the whole package.
   */
  readonly isolateInlineComponents?: boolean;
}

export type ManifestValidationResult =
  | {
      readonly ok: true;
      readonly manifest: PluginManifest;
      readonly rawInlineMcp?: Record<string, unknown>;
      readonly rawInlineHooks?: Record<string, unknown>;
      readonly warnings: readonly ManifestWarning[];
      readonly hasPhase2Declarations: boolean;
      readonly hasHostModules: boolean;
    }
  | {
      readonly ok: false;
      readonly errors: readonly ManifestValidationError[];
      readonly warnings: readonly ManifestWarning[];
    };

export type AgentPluginSchemaVersion = "1.0.0" | "1.1.0";

export type AgentPluginValidationResult =
  | {
      readonly ok: true;
      readonly schemaVersion: AgentPluginSchemaVersion;
      readonly manifest: PluginManifest;
      readonly rawInlineMcp?: Record<string, unknown>;
      readonly rawInlineHooks?: Record<string, unknown>;
      readonly warnings: readonly ManifestWarning[];
    }
  | {
      readonly ok: false;
      readonly errors: readonly ManifestValidationError[];
      readonly warnings: readonly ManifestWarning[];
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function filterKnownKeys(
  raw: Record<string, unknown>,
  knownKeys: ReadonlySet<string>,
  label: string,
  warnings: ManifestWarning[],
  omitKeys: ReadonlySet<string> = new Set()
): Record<string, unknown> {
  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (knownKeys.has(key)) {
      if (!omitKeys.has(key)) {
        filtered[key] = value;
      }
      continue;
    }
    warnings.push({
      code: "UNKNOWN_TOP_LEVEL_KEY",
      key,
      message: `Unknown top-level key "${key}" in ${label} was ignored.`,
    });
  }
  return filtered;
}

function hasPhase2Fields(manifest: PluginManifest): boolean {
  const hasThemes = (manifest.themes?.length ?? 0) > 0;
  const hasFileViewers = (manifest.ui?.fileViewers?.length ?? 0) > 0;
  const hasTemplates =
    (manifest.templates?.bots?.length ?? 0) > 0 ||
    (manifest.templates?.automations?.length ?? 0) > 0;
  return hasThemes || hasFileViewers || hasTemplates;
}

function hasRunnableUiViews(manifest: PluginManifest): boolean {
  return (
    (manifest.ui?.toolViews?.length ?? 0) > 0 ||
    (manifest.ui?.panelTabs?.length ?? 0) > 0 ||
    (manifest.ui?.pages?.length ?? 0) > 0
  );
}

/**
 * Check whether a Plugin declares at least one Phase 1 runnable capability.
 *
 * Packages that declare only `hostModules` and/or Phase 2 seams (`themes`,
 * `ui`, `templates`) with zero Phase 1 capabilities must be blocked at install
 * time. Pass `discovered` counts when filesystem auto-discovery already ran.
 */
export function hasPhase1RunnableCapabilities(
  manifest: PluginManifest,
  discovered?: {
    readonly skillCount?: number;
    readonly mcpCount?: number;
    readonly hookCount?: number;
  }
): boolean {
  const hasDeps =
    manifest.registryDependencies !== undefined &&
    Object.keys(manifest.registryDependencies).length > 0;

  if (discovered !== undefined) {
    return (
      (discovered.skillCount ?? 0) > 0 ||
      (discovered.mcpCount ?? 0) > 0 ||
      (discovered.hookCount ?? 0) > 0 ||
      hasDeps ||
      hasRunnableUiViews(manifest)
    );
  }

  const hasSkills =
    manifest.skills !== undefined &&
    (typeof manifest.skills === "string" || manifest.skills.length > 0);
  const hasMcp =
    manifest.mcp !== undefined &&
    (typeof manifest.mcp === "string" || Object.keys(manifest.mcp).length > 0);
  const hasHooks =
    manifest.hooks !== undefined &&
    (typeof manifest.hooks === "string" ||
      countPluginHooks(manifest.hooks) > 0);

  return (
    hasSkills || hasMcp || hasHooks || hasDeps || hasRunnableUiViews(manifest)
  );
}

/**
 * Validate a native `aify-plugin.json` manifest completely offline.
 *
 * - Rejects `manifestVersion > 1` and `minHostVersion > currentHostVersion`.
 * - Enforces `./` relative path rules on all package-relative references.
 * - Warns and skips unknown top-level keys under `manifestVersion: 1`.
 * - Warns on reserved `hostModules` and Phase 2 declarations.
 */
export function validateAifyPluginManifest(
  raw: unknown,
  options: ValidateManifestOptions = {}
): ManifestValidationResult {
  const warnings: ManifestWarning[] = [];

  if (!isRecord(raw)) {
    return {
      ok: false,
      errors: [
        {
          code: "INVALID_MANIFEST_OBJECT",
          message: "Plugin Manifest must be a JSON object.",
        },
      ],
      warnings,
    };
  }

  const rawVersion = raw.manifestVersion;
  if (
    typeof rawVersion === "number" &&
    Number.isInteger(rawVersion) &&
    rawVersion > SUPPORTED_PLUGIN_MANIFEST_VERSION
  ) {
    return {
      ok: false,
      errors: [
        {
          code: "UNSUPPORTED_MANIFEST_VERSION",
          path: "manifestVersion",
          message: `manifestVersion ${rawVersion} is newer than supported version ${SUPPORTED_PLUGIN_MANIFEST_VERSION}. Upgrade Aify Zero to load this Plugin.`,
        },
      ],
      warnings,
    };
  }

  const knownPayload = filterKnownKeys(
    raw,
    KNOWN_AIFY_MANIFEST_V1_KEYS,
    "aify-plugin.json",
    warnings,
    new Set(["$schema"])
  );

  const schema = options.isolateInlineComponents
    ? pluginManifestLenientComponentsSchema
    : pluginManifestSchema;
  const parsed = schema.safeParse(knownPayload);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => ({
        code: "SCHEMA_VALIDATION_FAILED",
        path: issue.path.join(".") || undefined,
        message: issue.message,
      })),
      warnings,
    };
  }

  const parsedData = parsed.data;
  const rawInlineMcp =
    options.isolateInlineComponents && isRecord(parsedData.mcp)
      ? parsedData.mcp
      : undefined;
  const rawInlineHooks =
    options.isolateInlineComponents && isRecord(parsedData.hooks)
      ? parsedData.hooks
      : undefined;

  const manifest: PluginManifest = {
    ...parsedData,
    ...(rawInlineMcp === undefined ? {} : { mcp: undefined }),
    ...(rawInlineHooks === undefined ? {} : { hooks: undefined }),
  } as PluginManifest;

  const hostVersion = options.currentHostVersion ?? DEFAULT_HOST_VERSION;
  if (
    manifest.minHostVersion !== undefined &&
    isValidSemver(hostVersion) &&
    compareSemver(manifest.minHostVersion, hostVersion) > 0
  ) {
    return {
      ok: false,
      errors: [
        {
          code: "HOST_VERSION_TOO_LOW",
          path: "minHostVersion",
          message: `Plugin "${manifest.name}" requires Aify Zero >= ${manifest.minHostVersion} (current host: ${hostVersion}). Upgrade Aify Zero to load this Plugin.`,
        },
      ],
      warnings,
    };
  }

  const hasHostModules = manifest.hostModules !== undefined;
  if (hasHostModules) {
    warnings.push({
      code: "RESERVED_HOST_MODULES_SKIPPED",
      key: "hostModules",
      message:
        'Reserved "hostModules" field is not supported in Phase 1 and was skipped.',
    });
  }

  const hasPhase2Declarations = hasPhase2Fields(manifest);
  if (hasPhase2Declarations) {
    warnings.push({
      code: "PHASE2_CAPABILITY_RESERVED",
      message:
        "Reserved declarations (themes, templates, ui.fileViewers) are validated and reserved for a later milestone.",
    });
  }

  return {
    ok: true,
    manifest,
    ...(rawInlineMcp === undefined ? {} : { rawInlineMcp }),
    ...(rawInlineHooks === undefined ? {} : { rawInlineHooks }),
    warnings,
    hasPhase2Declarations,
    hasHostModules,
  };
}

const AGENT_PLUGINS_SCHEMA_VERSIONS: Readonly<
  Record<string, AgentPluginSchemaVersion>
> = {
  "https://agent-plugins.org/schemas/v1.0.0/plugin.json": "1.0.0",
  "https://agent-plugins.org/schemas/1.0.0/plugin.json": "1.0.0",
  "https://agent-plugins.org/schemas/v1.1.0/plugin.json": "1.1.0",
  "https://agent-plugins.org/schemas/1.1.0/plugin.json": "1.1.0",
};

const KNOWN_AGENT_PLUGIN_1_0_KEYS = new Set([
  "$schema",
  "name",
  "version",
  "displayName",
  "description",
  "author",
  "license",
  "homepage",
  "repository",
  "keywords",
  "skills",
  "mcp",
  "mcpServers",
]);

const KNOWN_AGENT_PLUGIN_1_1_KEYS = new Set([
  ...KNOWN_AGENT_PLUGIN_1_0_KEYS,
  "hooks",
]);

/** Convert `agent-plugins.org` hook `timeout` (seconds) into `timeoutMs` without stripping it. */
function normalizeAgentHookHandler(raw: unknown): unknown {
  if (!isRecord(raw)) {
    return raw;
  }
  if (
    typeof raw.timeout === "number" &&
    raw.timeout > 0 &&
    raw.timeoutMs === undefined
  ) {
    const rest = { ...raw };
    delete rest.timeout;
    return {
      ...rest,
      timeoutMs: Math.min(Math.round(raw.timeout * 1000), 120_000),
    };
  }
  return raw;
}

function normalizeAgentInlineHooks(raw: unknown): unknown {
  if (!isRecord(raw)) {
    return raw;
  }
  const source = isRecord(raw.hooks) ? raw.hooks : raw;
  const out: Record<string, unknown> = {};
  for (const [event, handlers] of Object.entries(source)) {
    out[event] = Array.isArray(handlers)
      ? handlers.map(normalizeAgentHookHandler)
      : handlers;
  }
  return out;
}

const agentPluginBaseSchema = z.object({
  $schema: z.string().min(1).optional(),
  name: pluginNameFieldSchema,
  version: pluginVersionFieldSchema,
  displayName: z.string().min(1).optional(),
  description: z.string().optional(),
  author: z.union([z.string().min(1), pluginAuthorSchema]).optional(),
  license: z.string().min(1).optional(),
  homepage: z.string().min(1).optional(),
  repository: z
    .union([z.string().min(1), z.object({ url: z.string().min(1) })])
    .optional(),
  keywords: z.array(z.string().min(1)).optional(),
  skills: skillsFieldSchema.optional(),
});

const agentPluginStrict10Schema = agentPluginBaseSchema.extend({
  mcp: z
    .union([
      packageRelativePathSchema,
      z.record(z.string(), pluginMcpServerSpecSchema),
    ])
    .optional(),
  mcpServers: z.record(z.string(), pluginMcpServerSpecSchema).optional(),
});

const agentPluginStrict11Schema = agentPluginStrict10Schema.extend({
  hooks: z.union([packageRelativePathSchema, pluginHooksSpecSchema]).optional(),
});

const agentPluginLenient10Schema = agentPluginBaseSchema.extend({
  mcp: z
    .union([packageRelativePathSchema, z.record(z.string(), z.unknown())])
    .optional(),
  mcpServers: z.record(z.string(), z.unknown()).optional(),
});

const agentPluginLenient11Schema = agentPluginLenient10Schema.extend({
  hooks: z
    .union([packageRelativePathSchema, z.record(z.string(), z.unknown())])
    .optional(),
});

function resolveAgentPluginSchemaVersion(
  schemaUrl: string | undefined
): AgentPluginSchemaVersion | null {
  if (schemaUrl === undefined) {
    return "1.1.0";
  }
  const exact = AGENT_PLUGINS_SCHEMA_VERSIONS[schemaUrl];
  if (exact !== undefined) {
    return exact;
  }
  const versionMatch = /\/v?(\d+\.\d+\.\d+)\/plugin\.json$/u.exec(schemaUrl);
  if (versionMatch) {
    const [, ver] = versionMatch;
    if (ver === "1.0.0" || ver === "1.1.0") {
      return ver;
    }
    return null;
  }
  return null;
}

/**
 * Validate and losslessly adapt an `agent-plugins.org` (`1.0.0`/`1.1.0`)
 * `plugin.json` manifest into the unified `PluginManifest` offline.
 *
 * Bundled schema rules are selected by `$schema` (`1.0.0` vs `1.1.0`) without
 * any network access.
 */
export function validateAgentPluginManifest(
  raw: unknown,
  options: Pick<ValidateManifestOptions, "isolateInlineComponents"> = {}
): AgentPluginValidationResult {
  const warnings: ManifestWarning[] = [];

  if (!isRecord(raw)) {
    return {
      ok: false,
      errors: [
        {
          code: "INVALID_MANIFEST_OBJECT",
          message: "agent-plugins.org plugin.json must be a JSON object.",
        },
      ],
      warnings,
    };
  }

  const rawSchemaUrl =
    typeof raw.$schema === "string" ? raw.$schema : undefined;
  const schemaVersion = resolveAgentPluginSchemaVersion(rawSchemaUrl);
  if (schemaVersion === null) {
    return {
      ok: false,
      errors: [
        {
          code: "UNSUPPORTED_SCHEMA_VERSION",
          path: "$schema",
          message: `Unsupported agent-plugins.org schema "${rawSchemaUrl}". Supported versions: 1.0.0, 1.1.0.`,
        },
      ],
      warnings,
    };
  }

  const knownKeys =
    schemaVersion === "1.0.0"
      ? KNOWN_AGENT_PLUGIN_1_0_KEYS
      : KNOWN_AGENT_PLUGIN_1_1_KEYS;
  const knownPayload = filterKnownKeys(
    raw,
    knownKeys,
    `plugin.json (${schemaVersion})`,
    warnings
  );
  if (schemaVersion === "1.1.0" && isRecord(knownPayload.hooks)) {
    knownPayload.hooks = normalizeAgentInlineHooks(knownPayload.hooks);
  }

  const schema =
    schemaVersion === "1.0.0"
      ? options.isolateInlineComponents
        ? agentPluginLenient10Schema
        : agentPluginStrict10Schema
      : options.isolateInlineComponents
        ? agentPluginLenient11Schema
        : agentPluginStrict11Schema;

  const parsed = schema.safeParse(knownPayload);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => ({
        code: "SCHEMA_VALIDATION_FAILED",
        path: issue.path.join(".") || undefined,
        message: issue.message,
      })),
      warnings,
    };
  }

  const { data } = parsed;
  const author =
    typeof data.author === "string" ? { name: data.author } : data.author;
  const repository =
    typeof data.repository === "object" ? data.repository.url : data.repository;

  const rawMcpCandidate = data.mcp ?? data.mcpServers;
  const rawInlineMcp =
    options.isolateInlineComponents && isRecord(rawMcpCandidate)
      ? rawMcpCandidate
      : undefined;
  const rawHooksCandidate = "hooks" in data ? data.hooks : undefined;
  const rawInlineHooks =
    options.isolateInlineComponents && isRecord(rawHooksCandidate)
      ? rawHooksCandidate
      : undefined;

  const manifest: PluginManifest = {
    manifestVersion: 1,
    name: data.name,
    version: data.version,
    ...(data.displayName === undefined
      ? {}
      : { displayName: data.displayName }),
    ...(data.description === undefined
      ? {}
      : { description: data.description }),
    ...(author === undefined ? {} : { author }),
    ...(data.license === undefined ? {} : { license: data.license }),
    ...(data.homepage === undefined ? {} : { homepage: data.homepage }),
    ...(repository === undefined ? {} : { repository }),
    ...(data.keywords === undefined ? {} : { keywords: data.keywords }),
    ...(data.skills === undefined ? {} : { skills: data.skills }),
    ...(rawInlineMcp === undefined && rawMcpCandidate !== undefined
      ? {
          mcp: rawMcpCandidate as string | Record<string, PluginMcpServerSpec>,
        }
      : {}),
    ...(rawInlineHooks === undefined && rawHooksCandidate !== undefined
      ? { hooks: rawHooksCandidate as string | PluginHooksSpec }
      : {}),
  };

  return {
    ok: true,
    schemaVersion,
    manifest,
    ...(rawInlineMcp === undefined ? {} : { rawInlineMcp }),
    ...(rawInlineHooks === undefined ? {} : { rawInlineHooks }),
    warnings,
  };
}
