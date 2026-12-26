import { z } from "zod";

import {
  capabilityScopeSchema,
  installRecordKindSchema,
  pluginHookEventSchema,
  resolvedPinSchema,
} from "./plugin-manifest";

/** Direction of a versioned Plugin install operation. */
export const pluginUpgradeDirectionSchema = z.enum([
  "upgrade",
  "downgrade",
  "reinstall",
]);
export type PluginUpgradeDirection = z.infer<
  typeof pluginUpgradeDirectionSchema
>;

/** Summary of one MCP Server transport specification used in upgrade diffs. */
export const pluginMcpDiffSnapshotSchema = z.object({
  transportType: z.enum(["stdio", "http", "sse"]),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  url: z.string().optional(),
  headerKeys: z.array(z.string()).optional(),
  authType: z.enum(["none", "headers", "oauth"]).optional(),
});
export type PluginMcpDiffSnapshot = z.infer<typeof pluginMcpDiffSnapshotSchema>;

/** Security diff entry describing one added, removed, or changed MCP Server. */
export const pluginMcpDiffEntrySchema = z.object({
  canonicalId: z.string().min(1),
  serverKey: z.string().min(1),
  runtimeName: z.string().min(1),
  change: z.enum(["added", "removed", "changed"]),
  before: pluginMcpDiffSnapshotSchema.optional(),
  after: pluginMcpDiffSnapshotSchema.optional(),
});
export type PluginMcpDiffEntry = z.infer<typeof pluginMcpDiffEntrySchema>;

/** Summary of one Plugin Hook specification used in upgrade diffs. */
export const pluginHookDiffSnapshotSchema = z.object({
  command: z.string().min(1),
  scriptPath: z.string(),
  onError: z.enum(["continue", "deny"]),
  matcher: z.string().optional(),
});
export type PluginHookDiffSnapshot = z.infer<
  typeof pluginHookDiffSnapshotSchema
>;

/** Security diff entry describing one added, removed, or changed Plugin Hook. */
export const pluginHookDiffEntrySchema = z.object({
  canonicalId: z.string().min(1),
  event: pluginHookEventSchema,
  hookKey: z.string().min(1),
  id: z.string().min(1).optional(),
  change: z.enum(["added", "removed", "changed"]),
  before: pluginHookDiffSnapshotSchema.optional(),
  after: pluginHookDiffSnapshotSchema.optional(),
});
export type PluginHookDiffEntry = z.infer<typeof pluginHookDiffEntrySchema>;

/** Warning emitted when an upgrade changes the stable key of a previously muted hook. */
export const mutedHookKeyChangeSchema = z.object({
  canonicalId: z.string().min(1),
  event: pluginHookEventSchema,
  previousHookKey: z.string().min(1),
  nextHookKey: z.string().min(1).nullable(),
  keptMutedByDefault: z.boolean(),
  reason: z.string().min(1),
});
export type MutedHookKeyChange = z.infer<typeof mutedHookKeyChangeSchema>;

/** Security diff entry for one `registryDependencies` change. */
export const pluginDependencyDiffEntrySchema = z.object({
  canonicalId: z.string().min(1),
  action: z.enum(["install", "upgrade", "reuse", "remove"]),
  fromRange: z.string().optional(),
  toRange: z.string().optional(),
  fromVersion: z.string().optional(),
  toVersion: z.string().optional(),
});
export type PluginDependencyDiffEntry = z.infer<
  typeof pluginDependencyDiffEntrySchema
>;

/** Security diff entry for one configuration or Managed Secret field change. */
export const pluginConfigDiffEntrySchema = z.object({
  canonicalId: z.string().min(1),
  key: z.string().min(1),
  isSecret: z.boolean(),
  change: z.enum([
    "added-required",
    "added-optional",
    "deprecated",
    "restored",
  ]),
});
export type PluginConfigDiffEntry = z.infer<typeof pluginConfigDiffEntrySchema>;

/** One trusted Project whose `.aify-zero/plugins.json` references an upgraded Plugin. */
export const affectedTrustedProjectSchema = z.object({
  projectId: z.string().min(1),
  projectName: z.string().min(1),
  primaryDir: z.string().min(1),
  canonicalId: z.string().min(1),
  declaredRange: z.string().optional(),
  compatible: z.boolean(),
  reason: z.string().optional(),
});
export type AffectedTrustedProject = z.infer<
  typeof affectedTrustedProjectSchema
>;

/** One node in an atomic upgrade or co-staged dependency upgrade plan. */
export const pluginUpgradeNodeSchema = z.object({
  canonicalId: z.string().min(1),
  installId: z.string().min(1).optional(),
  name: z.string().min(1),
  kind: installRecordKindSchema,
  action: z.enum(["upgrade", "install", "reuse"]),
  fromPin: resolvedPinSchema.optional(),
  toPin: resolvedPinSchema,
  dependencies: z.array(z.string()),
});
export type PluginUpgradeNode = z.infer<typeof pluginUpgradeNodeSchema>;

/** Complete security diff preview produced before confirming an atomic upgrade or downgrade. */
export const pluginUpgradePreviewSchema = z.object({
  rootInstallId: z.string().min(1),
  rootCanonicalId: z.string().min(1),
  direction: pluginUpgradeDirectionSchema,
  canProceed: z.boolean(),
  blockers: z.array(z.string()),
  nodes: z.array(pluginUpgradeNodeSchema),
  diff: z.object({
    mcpChanges: z.array(pluginMcpDiffEntrySchema),
    hookChanges: z.array(pluginHookDiffEntrySchema),
    mutedHookKeyChanges: z.array(mutedHookKeyChangeSchema),
    dependencyChanges: z.array(pluginDependencyDiffEntrySchema),
    configChanges: z.array(pluginConfigDiffEntrySchema),
  }),
  affectedTrustedProjects: z.array(affectedTrustedProjectSchema),
});
export type PluginUpgradePreview = z.infer<typeof pluginUpgradePreviewSchema>;

/** One dependency eligible for coordinated offline rollback alongside a parent Plugin. */
export const pluginRollbackDependencyCandidateSchema = z.object({
  installId: z.string().min(1),
  canonicalId: z.string().min(1),
  currentPin: resolvedPinSchema,
  targetPin: resolvedPinSchema,
  previousRevision: z.string().min(1),
});
export type PluginRollbackDependencyCandidate = z.infer<
  typeof pluginRollbackDependencyCandidateSchema
>;

/** Blocker preventing two-slot offline rollback. */
export const pluginRollbackBlockerSchema = z.object({
  reason: z.string().min(1),
  blockingPlugins: z.array(z.string()),
});
export type PluginRollbackBlocker = z.infer<typeof pluginRollbackBlockerSchema>;

/** Preview returned before executing a two-slot offline rollback. */
export const pluginRollbackPreviewSchema = z.object({
  installId: z.string().min(1),
  canonicalId: z.string().min(1),
  canRollback: z.boolean(),
  currentPin: resolvedPinSchema,
  targetPin: resolvedPinSchema.nullable(),
  activeRevision: z.string().min(1),
  previousRevision: z.string().min(1).nullable(),
  coordinatedDependencies: z.array(pluginRollbackDependencyCandidateSchema),
  blockers: z.array(pluginRollbackBlockerSchema),
  restoredDeprecatedConfigKeys: z.array(z.string()),
});
export type PluginRollbackPreview = z.infer<typeof pluginRollbackPreviewSchema>;

/** Two-level diagnostic severity for Capabilities Page and contextual Session views. */
export const diagnosticSeveritySchema = z.enum(["notice", "alert"]);
export type DiagnosticSeverity = z.infer<typeof diagnosticSeveritySchema>;

/** Canonical diagnostic codes across neutral notices and actionable alerts. */
export const pluginDiagnosticCodeSchema = z.enum([
  "shadowed",
  "disambiguated",
  "name-conflict",
  "quarantined",
  "needs-config",
  "circuit-open",
  "broken",
]);
export type PluginDiagnosticCode = z.infer<typeof pluginDiagnosticCodeSchema>;

/** Direct remediation action types surfaced on diagnostic items. */
export const pluginDiagnosticActionKindSchema = z.enum([
  "disable-local-override",
  "rename-runtime-name",
  "disable-component",
  "disable-plugin",
  "refetch-pin",
  "rollback",
  "open-config",
  "confirm-url-secret-inheritance",
  "retry-mcp",
  "reload-plugin",
]);
export type PluginDiagnosticActionKind = z.infer<
  typeof pluginDiagnosticActionKindSchema
>;

/** One direct remediation action attached to a diagnostic item. */
export const pluginDiagnosticActionSchema = z.object({
  kind: pluginDiagnosticActionKindSchema,
  label: z.string().min(1),
  installId: z.string().min(1).optional(),
  canonicalId: z.string().min(1).optional(),
  componentKey: z.string().min(1).optional(),
  serverId: z.string().min(1).optional(),
  configFingerprint: z.string().min(1).optional(),
  suggestedRuntimeName: z.string().min(1).optional(),
  scope: capabilityScopeSchema.optional(),
  scopeId: z.string().min(1).optional(),
  urlFingerprint: z.string().min(1).optional(),
  skillName: z.string().min(1).optional(),
});
export type PluginDiagnosticAction = z.infer<
  typeof pluginDiagnosticActionSchema
>;

/** One structured diagnostic item returned by global or contextual diagnostics. */
export const pluginDiagnosticItemSchema = z.object({
  id: z.string().min(1),
  severity: diagnosticSeveritySchema,
  code: pluginDiagnosticCodeSchema,
  scope: capabilityScopeSchema,
  title: z.string().min(1),
  message: z.string().min(1),
  canonicalId: z.string().min(1).optional(),
  installId: z.string().min(1).optional(),
  componentType: z.enum(["skill", "mcp", "hook", "plugin"]).optional(),
  componentKey: z.string().min(1).optional(),
  blocking: z.boolean().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
  actions: z.array(pluginDiagnosticActionSchema),
});
export type PluginDiagnosticItem = z.infer<typeof pluginDiagnosticItemSchema>;

/** Dual-view diagnostic report backing Capabilities Page and Bot/Project/Session views. */
export const pluginDiagnosticsReportSchema = z.object({
  view: z.enum(["global", "bot", "project", "session"]),
  context: z
    .object({
      sessionId: z.string().min(1).optional(),
      botId: z.string().min(1).optional(),
      projectId: z.string().min(1).optional(),
    })
    .optional(),
  trustState: z
    .enum([
      "not-required",
      "untrusted",
      "trusted",
      "stale-fingerprint",
      "safe-mode",
    ])
    .optional(),
  items: z.array(pluginDiagnosticItemSchema),
  summary: z.object({
    total: z.number().int().nonnegative(),
    notices: z.number().int().nonnegative(),
    alerts: z.number().int().nonnegative(),
    byCode: z.record(z.string(), z.number().int().nonnegative()),
  }),
});
export type PluginDiagnosticsReport = z.infer<
  typeof pluginDiagnosticsReportSchema
>;
