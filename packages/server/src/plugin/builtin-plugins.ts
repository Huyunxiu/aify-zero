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

  /** Extract UI view descriptors (`toolView`, `panelTab`, `page`) for one enabled Built-in Plugin. */
  listViewDescriptors(
    definition: BuiltInPluginDefinition
  ): PluginViewDescriptor[] {
    if (!this.isEnabled(definition.canonicalId)) {
      return [];
    }
    const installId = `builtin:${definition.canonicalId}`;
    const displayName =
      definition.manifest.displayName ?? definition.manifest.name;
    const out: PluginViewDescriptor[] = [];

    for (const view of definition.manifest.ui?.toolViews ?? []) {
      out.push({
        slot: "toolView",
        installId,
        canonicalId: definition.canonicalId,
        pluginName: definition.manifest.name,
        pluginDisplayName: displayName,
        origin: "builtin",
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
        scope: "operator",
      });
    }
    for (const tab of definition.manifest.ui?.panelTabs ?? []) {
      out.push({
        slot: "panelTab",
        installId,
        canonicalId: definition.canonicalId,
        pluginName: definition.manifest.name,
        pluginDisplayName: displayName,
        origin: "builtin",
        viewId: tab.id,
        title: tab.title,
        ...(tab.icon === undefined ? {} : { icon: tab.icon }),
        entry: tab.entry,
        trust: tab.trust ?? "plugin",
        ...(tab.server === undefined ? {} : { serverKey: tab.server }),
        ...(tab.allowedTools === undefined
          ? {}
          : { allowedTools: tab.allowedTools }),
        ...(tab.csp === undefined ? {} : { csp: tab.csp }),
        ...(tab.permissions === undefined
          ? {}
          : { permissions: tab.permissions }),
        scope: "operator",
      });
    }
    for (const page of definition.manifest.ui?.pages ?? []) {
      out.push({
        slot: "page",
        installId,
        canonicalId: definition.canonicalId,
        pluginName: definition.manifest.name,
        pluginDisplayName: displayName,
        origin: "builtin",
        viewId: page.id,
        title: page.title,
        ...(page.icon === undefined ? {} : { icon: page.icon }),
        entry: page.entry,
        trust: page.trust ?? "plugin",
        ...(page.server === undefined ? {} : { serverKey: page.server }),
        ...(page.allowedTools === undefined
          ? {}
          : { allowedTools: page.allowedTools }),
        ...(page.csp === undefined ? {} : { csp: page.csp }),
        ...(page.permissions === undefined
          ? {}
          : { permissions: page.permissions }),
        scope: "operator",
      });
    }

    return out;
  }
}

/** Check whether an `installId` belongs to a bundled Built-in Plugin. */
export function isBuiltInPluginInstallId(installId: string): boolean {
  return installId.startsWith("builtin:");
}
