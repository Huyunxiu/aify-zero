import type { MCPTransport } from "@ai-sdk/mcp";
import {
  computeMcpConfigFingerprint,
  computeMcpTransportDigest,
} from "@workspace/agent";
import type { RuntimeMcpServer } from "@workspace/agent";
import type {
  GenericPluginSessionContext,
  InstallRecord,
  PluginManifest,
  PluginViewDescriptor,
} from "@workspace/shared/plugin";
import { validateAifyPluginManifest } from "@workspace/shared/plugin";

import type { PersistedBuiltInPluginState } from "./builtin-plugin-state.repository";
import type { BuiltInServerConfigSpec } from "./config/plugin-config.service";
import type { LoadedPluginSkill } from "./manifest-loader";
import { buildPluginMcpServerName } from "./plugin.service";

/** Definition of one app-bundled first-party Built-in Plugin (`Origin: builtin`). */
export interface BuiltInPluginDefinition {
  /** Stable canonical id (for example `@aify/artifacts`). */
  readonly canonicalId: string;
  /** Standard `aify-plugin.json` manifest validated with the same rules as external Plugins. */
  readonly manifest: PluginManifest;
  /** Optional bundled root directory holding `./ui/` or `./skills/` assets. */
  readonly rootPath?: string;
  /** Optional bundled static runtime asset directory served via `/api/plugin-sandbox/builtin-assets/`. */
  readonly assetsRoot?: string;
  /**
   * Optional asset path resolver for aliases or compatible version fallbacks.
   * Returned paths are still validated for containment inside `assetsRoot`.
   */
  readonly resolveAssetPath?: (relPath: string) =>
    | {
        readonly relativePath: string;
        readonly immutable: boolean;
      }
    | undefined;
  /** Optional persistent data directory for this Built-in Plugin. */
  readonly dataDir: string;
  /** Optional bundled skills shipped by this Built-in Plugin. */
  readonly skills?: readonly LoadedPluginSkill[];
  /** Default global enabled state before Operator toggles it. */
  readonly defaultEnabled?: boolean;
  /**
   * Optional in-process MCP transport factories keyed by manifest `serverKey`.
   * Receives generic read-only session context (`ancestorSessionIds`, etc.).
   */
  readonly inProcessServers?: Readonly<
    Record<
      string,
      {
        readonly description?: string;
        readonly exposure?: "direct" | "deferred";
        /** Tool names allowed to run without prompting under non-readonly session policies. */
        readonly autoApproveTools?: readonly string[];
        /** Optional explicit config/secret keys required for this server to mount; defaults to all `required: true` manifest keys. */
        readonly requiredConfigKeys?: readonly string[];
        readonly createTransport: (
          context: GenericPluginSessionContext
        ) => MCPTransport;
      }
    >
  >;
}

/**
 * In-memory registry of bundled first-party Built-in Plugins (`Origin: builtin`).
 *
 * Built-in Plugins share the same manifest contract, Capabilities Page listing,
 * and global/per-Bot disable toggles as external Plugins, while running their
 * MCP servers in-process and blocking uninstall/upgrade.
 */
export class BuiltInPluginRegistry {
  readonly #definitions = new Map<string, BuiltInPluginDefinition>();
  readonly #enabledOverrides = new Map<string, boolean>();
  readonly #disabledComponents = new Map<string, Set<string>>();

  register(definition: BuiltInPluginDefinition): void {
    const validated = validateAifyPluginManifest(definition.manifest);
    if (!validated.ok) {
      const detail = validated.errors.map((e) => e.message).join("; ");
      throw new Error(
        `Invalid Built-in Plugin manifest "${definition.canonicalId}": ${detail}`
      );
    }
    this.#definitions.set(definition.canonicalId, {
      ...definition,
      manifest: validated.manifest,
    });
  }

  get(canonicalId: string): BuiltInPluginDefinition | undefined {
    return this.#definitions.get(canonicalId);
  }

  list(): readonly BuiltInPluginDefinition[] {
    return [...this.#definitions.values()];
  }

  hydrate(rows: readonly PersistedBuiltInPluginState[]): void {
    for (const row of rows) {
      this.#enabledOverrides.set(row.canonicalId, row.enabled);
      this.#disabledComponents.set(
        row.canonicalId,
        new Set(row.disabledComponents)
      );
    }
  }

  getState(canonicalId: string): {
    readonly enabled: boolean;
    readonly disabledComponents: readonly string[];
  } {
    return {
      enabled: this.isEnabled(canonicalId),
      disabledComponents: this.getDisabledComponents(canonicalId),
    };
  }

  isEnabled(canonicalId: string): boolean {
    const override = this.#enabledOverrides.get(canonicalId);
    if (override !== undefined) {
      return override;
    }
    return this.#definitions.get(canonicalId)?.defaultEnabled ?? true;
  }

  setEnabled(canonicalId: string, enabled: boolean): boolean {
    if (!this.#definitions.has(canonicalId)) {
      return false;
    }
    this.#enabledOverrides.set(canonicalId, enabled);
    return true;
  }

  getDisabledComponents(canonicalId: string): string[] {
    return [...(this.#disabledComponents.get(canonicalId) ?? [])];
  }

  setComponentDisabled(
    canonicalId: string,
    componentKey: string,
    disabled: boolean
  ): boolean {
    if (!this.#definitions.has(canonicalId)) {
      return false;
    }
    let set = this.#disabledComponents.get(canonicalId);
    if (!set) {
      set = new Set();
      this.#disabledComponents.set(canonicalId, set);
    }
    if (disabled) {
      set.add(componentKey);
    } else {
      set.delete(componentKey);
    }
    return true;
  }

  /** Synthesize an `InstallRecord`-shaped view so Built-in Plugins fit the unified Capabilities UI. */
  toInstallRecord(definition: BuiltInPluginDefinition): InstallRecord {
    const installId = `builtin:${definition.canonicalId}`;
    return {
      installId,
      canonicalId: definition.canonicalId,
      kind: "plugin",
      format: "aify-native",
      source: {
        kind: "builtin",
        locator: definition.canonicalId,
      },
      pin: {
        version: definition.manifest.version,
      },
      activeRevision: "builtin",
      previousRevision: null,
      installMode: "builtin",
      localPath: definition.rootPath ?? null,
      runtimeName: null,
      enabled: this.isEnabled(definition.canonicalId),
      defaultForAllBots: true,
      disabledComponents: this.getDisabledComponents(definition.canonicalId),
      installedBy: "operator",
      dependents: [],
      status: "active",
      errorSummary: null,
      installedAt: 0,
      updatedAt: 0,
    };
  }

  listViewDescriptors(
    definition: BuiltInPluginDefinition
  ): PluginViewDescriptor[] {
    if (!this.isEnabled(definition.canonicalId)) {
      return [];
    }
    return viewDescriptorsFromManifest({
      manifest: definition.manifest,
      installId: `builtin:${definition.canonicalId}`,
      canonicalId: definition.canonicalId,
      origin: "builtin",
      scope: "operator",
      disabledComponents: new Set(
        this.getDisabledComponents(definition.canonicalId)
      ),
    });
  }
}

/** Build Plugin View descriptors (`toolView`, `panelTab`, `page`) from one manifest. */
export function viewDescriptorsFromManifest(input: {
  readonly manifest: PluginManifest;
  readonly installId?: string;
  readonly canonicalId: string;
  readonly origin: "builtin" | "plugin" | "registry";
  readonly scope: "operator";
  readonly disabledComponents?: ReadonlySet<string>;
}): PluginViewDescriptor[] {
  const { manifest } = input;
  const displayName = manifest.displayName ?? manifest.name;
  const out: PluginViewDescriptor[] = [];

  for (const view of manifest.ui?.toolViews ?? []) {
    if (input.disabledComponents?.has(`ui:${view.id}`)) {
      continue;
    }
    out.push({
      slot: "toolView",
      ...(input.installId === undefined ? {} : { installId: input.installId }),
      canonicalId: input.canonicalId,
      pluginName: manifest.name,
      pluginDisplayName: displayName,
      origin: input.origin,
      viewId: view.id,
      title: view.title,
      entry: view.entry,
      trust: view.trust ?? "plugin",
      serverKey: view.server,
      tools: view.tools,
      ...(view.allowedTools === undefined
        ? {}
        : { allowedTools: view.allowedTools }),
      ...(view.csp === undefined ? {} : { csp: view.csp }),
      ...(view.permissions === undefined
        ? {}
        : { permissions: view.permissions }),
      ...(view.prefersBorder === undefined
        ? {}
        : { prefersBorder: view.prefersBorder }),
      scope: input.scope,
    });
  }

  const slotEntries = [
    ...(manifest.ui?.panelTabs ?? []).map((entry) => ({
      slot: "panelTab" as const,
      entry,
    })),
    ...(manifest.ui?.pages ?? []).map((entry) => ({
      slot: "page" as const,
      entry,
    })),
  ];
  for (const { slot, entry } of slotEntries) {
    if (input.disabledComponents?.has(`ui:${entry.id}`)) {
      continue;
    }
    out.push({
      slot,
      ...(input.installId === undefined ? {} : { installId: input.installId }),
      canonicalId: input.canonicalId,
      pluginName: manifest.name,
      pluginDisplayName: displayName,
      origin: input.origin,
      viewId: entry.id,
      title: entry.title,
      ...(entry.icon === undefined ? {} : { icon: entry.icon }),
      entry: entry.entry,
      trust: entry.trust ?? "plugin",
      ...(entry.server === undefined ? {} : { serverKey: entry.server }),
      ...(entry.allowedTools === undefined
        ? {}
        : { allowedTools: entry.allowedTools }),
      ...(entry.csp === undefined ? {} : { csp: entry.csp }),
      ...(entry.permissions === undefined
        ? {}
        : { permissions: entry.permissions }),
      scope: input.scope,
    });
  }

  for (const viewer of manifest.ui?.fileViewers ?? []) {
    if (input.disabledComponents?.has(`ui:${viewer.id}`)) {
      continue;
    }
    out.push({
      slot: "fileViewer",
      ...(input.installId === undefined ? {} : { installId: input.installId }),
      canonicalId: input.canonicalId,
      pluginName: manifest.name,
      pluginDisplayName: displayName,
      origin: input.origin,
      viewId: viewer.id,
      title: viewer.title,
      entry: viewer.entry,
      trust: viewer.trust ?? "plugin",
      extensions: viewer.extensions,
      ...(viewer.mediaTypes === undefined
        ? {}
        : { mediaTypes: viewer.mediaTypes }),
      ...(viewer.csp === undefined ? {} : { csp: viewer.csp }),
      ...(viewer.permissions === undefined
        ? {}
        : { permissions: viewer.permissions }),
      scope: input.scope,
    });
  }

  return out;
}

const BUILTIN_INSTALL_ID_PREFIX = "builtin:";

/** Return the Canonical Id of a Built-in Plugin `installId`, or `undefined` for another id. */
export function parseBuiltInPluginInstallId(
  installId: string
): string | undefined {
  return installId.startsWith(BUILTIN_INSTALL_ID_PREFIX)
    ? installId.slice(BUILTIN_INSTALL_ID_PREFIX.length)
    : undefined;
}

/** Check whether an `installId` belongs to a bundled Built-in Plugin. */
export function isBuiltInPluginInstallId(installId: string): boolean {
  return parseBuiltInPluginInstallId(installId) !== undefined;
}

/** Build the active in-process server config specs for a Built-in Plugin. */
export function listBuiltInServerConfigSpecs(
  definition: BuiltInPluginDefinition,
  disabledComponents?: ReadonlySet<string>
): BuiltInServerConfigSpec[] {
  const out: BuiltInServerConfigSpec[] = [];
  for (const [serverKey, server] of Object.entries(
    definition.inProcessServers ?? {}
  )) {
    if (disabledComponents?.has(`mcp:${serverKey}`)) {
      continue;
    }
    out.push({
      serverKey,
      ...(server.requiredConfigKeys === undefined
        ? {}
        : { requiredConfigKeys: server.requiredConfigKeys }),
    });
  }
  return out;
}

/**
 * Build the runtime-only in-process `RuntimeMcpServer` definition for one
 * Built-in Plugin server. Shared by session assembly and canvas on-demand access.
 *
 * `transportDigest` uses only the session-independent server identity so persistent
 * Project- and Bot-scoped Allow Rules keep matching across sessions, while
 * `configFingerprint` and `inProcessTransportKey` isolate per-session and per-config
 * runtime instances.
 */
export function buildBuiltInRuntimeMcpServer(input: {
  readonly definition: BuiltInPluginDefinition;
  readonly serverKey: string;
  readonly transportKey: string;
  readonly effectiveConfigFingerprint?: string;
  readonly exposure?: "direct" | "deferred";
}): RuntimeMcpServer {
  const { definition, serverKey, transportKey } = input;
  const installId = `builtin:${definition.canonicalId}`;
  const serverId = `builtin:${definition.canonicalId}:${serverKey}`;
  const serverName = buildPluginMcpServerName({
    canonicalId: definition.canonicalId,
    pluginName: definition.manifest.name,
    serverKey,
    serverCount: Object.keys(definition.inProcessServers ?? {}).length,
  });
  const transport = {
    type: "stdio" as const,
    command: "__in_process__",
    args: [] as string[],
    env: {} as Record<string, string>,
  };
  const baseConfig = {
    id: serverId,
    name: serverName,
    enabled: true,
    autoApprove: false,
    exposure: input.exposure ?? "direct",
    transport,
  };
  const resolvedTransportKey =
    input.effectiveConfigFingerprint === undefined
      ? transportKey
      : `${transportKey}:${input.effectiveConfigFingerprint}`;
  return {
    ...baseConfig,
    runtime: {
      origin: "builtin",
      serverIdentity: serverId,
      configFingerprint: computeMcpConfigFingerprint(
        baseConfig,
        resolvedTransportKey
      ),
      transportDigest: computeMcpTransportDigest(transport, serverId),
      canonicalId: definition.canonicalId,
      installId,
      serverKey,
      rootPath: definition.rootPath ?? definition.dataDir,
      inProcessTransportKey: resolvedTransportKey,
    },
  };
}
