import {
  computeMcpConfigFingerprint,
  computeMcpTransportDigest,
  installMcpServerIdentity,
  OPERATOR_CREDENTIAL_SCOPE,
  repoMcpServerIdentity,
} from "@workspace/agent";
import type {
  McpCredentialScopeRef,
  McpServerConfig,
  RuntimeMcpServer,
} from "@workspace/agent";
import type {
  CapabilityScope,
  ConfigFieldSpec,
  InstallRecord,
  PluginHooksSpec,
} from "@workspace/shared/plugin";

import type { McpHost } from "../mcp/host";
import type { PluginConfigService } from "./config/plugin-config.service";
import type { LoadedPluginMcpServer } from "./manifest-loader";
import { pluginMcpServerId } from "./mcp-server-id";
import type { WorkspaceTrustService } from "./trust/workspace-trust.service";

/** Input for building one managed (`plugin` or standalone `registry`) runtime MCP Server. */
export interface BuildManagedRuntimeMcpServerInput {
  readonly serverOwnerId: string;
  readonly canonicalId: string;
  readonly serverKey: string;
  readonly name: string;
  readonly recordKind: InstallRecord["kind"];
  readonly isRepoLocal: boolean;
  readonly enabled: boolean;
  /** Defaults to `"deferred"` unless explicitly promoted by the Operator. */
  readonly exposure?: "deferred" | "direct";
  readonly auth?: McpServerConfig["auth"];
  readonly transport: McpServerConfig["transport"];
  readonly credentialScope: McpCredentialScopeRef;
  /** Reuses `placeholder-engine` fingerprint when resolved; falls back to per-server config fingerprint. */
  readonly effectiveConfigFingerprint?: string;
  readonly rootPath?: string;
}

/**
 * Single authoritative builder for managed (`plugin` and standalone `registry`) `RuntimeMcpServer` entries.
 *
 * Always forces `autoApprove: false` and `exposure: "deferred"` per ADR 0089 §4.3.
 */
export function buildManagedRuntimeMcpServer(
  input: BuildManagedRuntimeMcpServerInput
): RuntimeMcpServer {
  const origin: "registry" | "plugin" =
    input.recordKind === "mcp-server" ? "registry" : "plugin";
  const serverIdentity = input.isRepoLocal
    ? repoMcpServerIdentity(input.canonicalId, input.serverKey)
    : installMcpServerIdentity(input.serverOwnerId, input.serverKey);
  const baseConfig: McpServerConfig = {
    id: pluginMcpServerId(input.serverOwnerId, input.serverKey),
    name: input.name,
    enabled: input.enabled,
    autoApprove: false,
    exposure: input.exposure ?? "deferred",
    ...(input.auth === undefined ? {} : { auth: input.auth }),
    transport: input.transport,
  };
  return {
    ...baseConfig,
    runtime: {
      origin,
      serverIdentity,
      configFingerprint:
        input.effectiveConfigFingerprint ??
        computeMcpConfigFingerprint(baseConfig),
      transportDigest: computeMcpTransportDigest(input.transport),
      credentialScope: input.credentialScope,
      canonicalId: input.canonicalId,
      ...(input.isRepoLocal ? {} : { installId: input.serverOwnerId }),
      serverKey: input.serverKey,
      ...(input.rootPath === undefined ? {} : { rootPath: input.rootPath }),
    },
  };
}

/** Target descriptor for scoped config/transport reconciliation. */
export interface ScopedPluginTransportTarget {
  readonly scopeId: string;
  readonly effectiveProjectId?: string;
  readonly installId?: string;
  readonly kind: InstallRecord["kind"];
  readonly isRepoLocal: boolean;
  readonly canonicalId: string;
  readonly schema?: Readonly<Record<string, ConfigFieldSpec>>;
  readonly mcpServers?: readonly LoadedPluginMcpServer[];
  readonly hooks?: PluginHooksSpec;
}

/**
 * Snapshot a plugin's resolved MCP transports at the edited scope before or after a config change.
 *
 * Captures the real `effectiveConfigFingerprint` from `resolvePluginRuntime` so `McpHost.reconcile`
 * retires matching pooled slots, while reading non-secret resolved transport templates so URL or
 * command changes still invalidate bound Allow Rules when secret inheritance enters `needs-config`.
 */
export async function snapshotScopedPluginTransports(input: {
  readonly target: ScopedPluginTransportTarget;
  readonly scope: CapabilityScope;
  readonly pluginConfigService: PluginConfigService;
  readonly workspaceTrustService: WorkspaceTrustService;
}): Promise<RuntimeMcpServer[]> {
  const { target, scope, pluginConfigService, workspaceTrustService } = input;
  if (!target.mcpServers || target.mcpServers.length === 0) {
    return [];
  }

  const repoConfigMap =
    target.effectiveProjectId === undefined
      ? undefined
      : await workspaceTrustService.getTrustedRepoConfig(
          target.effectiveProjectId
        );
  const repoConfig = repoConfigMap?.get(target.canonicalId);
  const commonScopeArgs = {
    ...(scope === "bot" ? { botId: target.scopeId } : {}),
    ...(target.effectiveProjectId === undefined
      ? {}
      : { projectId: target.effectiveProjectId }),
    ...(repoConfig === undefined ? {} : { repoConfig }),
  };

  const [templates, resolvedRuntime] = await Promise.all([
    pluginConfigService.resolveScopedTransportTemplates({
      canonicalId: target.canonicalId,
      schema: target.schema ?? {},
      mcpServers: target.mcpServers,
      targetScope: scope,
      ...commonScopeArgs,
    }),
    pluginConfigService.resolvePluginRuntime({
      canonicalId: target.canonicalId,
      schema: target.schema ?? {},
      mcpServers: target.mcpServers,
      hooks: target.hooks ?? {},
      ...commonScopeArgs,
    }),
  ]);

  const ownerId = target.installId ?? target.canonicalId;
  const credentialScope: McpCredentialScopeRef =
    scope === "operator"
      ? OPERATOR_CREDENTIAL_SCOPE
      : { scope, scopeId: target.scopeId };

  return templates.map((item) =>
    buildManagedRuntimeMcpServer({
      serverOwnerId: ownerId,
      canonicalId: target.canonicalId,
      serverKey: item.serverKey,
      name: item.serverKey,
      recordKind: target.kind,
      isRepoLocal: target.isRepoLocal,
      enabled: true,
      ...(item.auth === undefined ? {} : { auth: item.auth }),
      transport: item.transport,
      credentialScope,
      effectiveConfigFingerprint: resolvedRuntime.effectiveConfigFingerprint,
    })
  );
}

/** Reconcile a scoped plugin config mutation against `McpHost` and refresh operator MCP snapshots. */
export async function reconcileScopedPluginTransports(input: {
  readonly target: ScopedPluginTransportTarget;
  readonly scope: CapabilityScope;
  readonly before: readonly RuntimeMcpServer[];
  readonly pluginConfigService: PluginConfigService;
  readonly workspaceTrustService: WorkspaceTrustService;
  readonly mcpHost: McpHost;
  readonly reconcileOperatorMcp: () => Promise<void>;
}): Promise<void> {
  const after = await snapshotScopedPluginTransports({
    target: input.target,
    scope: input.scope,
    pluginConfigService: input.pluginConfigService,
    workspaceTrustService: input.workspaceTrustService,
  });
  if (input.before.length > 0 || after.length > 0) {
    await input.mcpHost.reconcile(
      input.before,
      after,
      input.scope === "operator"
        ? undefined
        : { scopeFilter: { scope: input.scope, scopeId: input.target.scopeId } }
    );
  }
  await input.reconcileOperatorMcp();
}
