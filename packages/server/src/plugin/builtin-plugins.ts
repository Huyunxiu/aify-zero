import type { MCPTransport } from "@ai-sdk/mcp";
import type {
  GenericPluginSessionContext,
  InstallRecord,
  PluginManifest,
  PluginViewDescriptor,
} from "@workspace/shared/plugin";
import { validateAifyPluginManifest } from "@workspace/shared/plugin";

import type { LoadedPluginSkill } from "./manifest-loader";

/** Definition of one app-bundled first-party Built-in Plugin (`Origin: builtin`). */
export interface BuiltInPluginDefinition {
  /** Stable canonical id (for example `@aify/artifacts`). */
  readonly canonicalId: string;
  /** Standard `aify-plugin.json` manifest validated with the same rules as external Plugins. */
  readonly manifest: PluginManifest;
  /** Optional bundled root directory holding `./ui/` or `./skills/` assets. */
  readonly rootPath?: string;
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

  return out;
}

/** Check whether an `installId` belongs to a bundled Built-in Plugin. */
export function isBuiltInPluginInstallId(installId: string): boolean {
  return installId.startsWith("builtin:");
}
