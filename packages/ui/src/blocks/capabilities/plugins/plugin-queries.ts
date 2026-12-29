import type { QueryClient } from "@tanstack/react-query";
import type { PluginDiagnosticItem } from "@workspace/shared/plugin";
import { pluginMcpServerId } from "@workspace/shared/plugin";
import type { client } from "@workspace/ui/lib/transport/orpc";

import type { PluginHealthState } from "./plugin-badges";

export { pluginMcpServerId };

export type PluginOverviewItem = Awaited<
  ReturnType<typeof client.plugin.list>
>["items"][number];

export type PluginDiagnosticsReport = Awaited<
  ReturnType<typeof client.plugin.diagnosticsGlobal>
>;

export type PluginScopedConfigView = Awaited<
  ReturnType<typeof client.plugin.getConfig>
>;

export type RegistrySourceItem = Awaited<
  ReturnType<typeof client.registry.list>
>["items"][number];

export type DiscoverPageItem = Awaited<
  ReturnType<typeof client.registry.discover>
>["pages"][number];

export type InstallPlanPreview = Awaited<
  ReturnType<typeof client.plugin.previewInstall>
>;

export type UpgradePlanPreview = Awaited<
  ReturnType<typeof client.plugin.previewUpgrade>
>;

export type RollbackPlanPreview = Awaited<
  ReturnType<typeof client.plugin.previewRollback>
>;

export type UninstallPlanPreview = Awaited<
  ReturnType<typeof client.plugin.previewUninstall>
>;

export type WorkspaceTrustStatus = Awaited<
  ReturnType<typeof client.project.inspectTrust>
>;

/** Whether a diagnostic item belongs to the given Install Record. */
export function matchesPluginDiagnostic(
  item: Pick<PluginDiagnosticItem, "installId" | "canonicalId">,
  plugin: Pick<PluginOverviewItem, "record">
): boolean {
  return (
    item.installId === plugin.record.installId ||
    item.canonicalId === plugin.record.canonicalId
  );
}

/** Resolve visual health state combining record status and alert diagnostics. */
export function resolvePluginHealthState(
  plugin: PluginOverviewItem,
  diagnostics: readonly PluginDiagnosticItem[]
): PluginHealthState {
  if (plugin.record.status === "quarantined") {
    return "quarantined";
  }
  if (plugin.record.status === "broken") {
    return "broken";
  }
  const hasAlert = diagnostics.some(
    (item) => item.severity === "alert" && matchesPluginDiagnostic(item, plugin)
  );
  return hasAlert ? "warning" : "active";
}

/** Display title for an Install Record, preferring manifest displayName/name over canonicalId. */
export function pluginDisplayName(item: PluginOverviewItem): string {
  return (
    item.manifest?.displayName ?? item.manifest?.name ?? item.record.canonicalId
  );
}

/** Return the Capability Origin (`builtin`, `plugin`, or `registry`) of an Install Record. */
export function pluginCapabilityOrigin(
  item: Pick<PluginOverviewItem, "record">
): "builtin" | "plugin" | "registry" {
  if (item.record.installMode === "builtin") {
    return "builtin";
  }
  return item.record.kind === "plugin" ? "plugin" : "registry";
}

/** Compact version or commit label for an Install Record pin. */
export function formatPinLabel(
  pin: {
    readonly version?: string;
    readonly commitSha?: string;
  },
  localFallback = "local"
): string {
  if (pin.version) {
    return pin.version.startsWith("v") ? pin.version : `v${pin.version}`;
  }
  if (pin.commitSha) {
    return pin.commitSha.slice(0, 8);
  }
  return localFallback;
}

/** Invalidate all TanStack Query caches impacted by a Plugin, Registry, or Workspace Trust mutation. */
export async function invalidatePluginQueries(
  queryClient: QueryClient
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["plugins"] }),
    queryClient.invalidateQueries({ queryKey: ["plugin-config"] }),
    queryClient.invalidateQueries({ queryKey: ["plugin-diagnostics-global"] }),
    queryClient.invalidateQueries({ queryKey: ["plugin-diagnostics-context"] }),
    queryClient.invalidateQueries({ queryKey: ["plugin-rollback-preview"] }),
    queryClient.invalidateQueries({ queryKey: ["capabilities-skills"] }),
    queryClient.invalidateQueries({ queryKey: ["mcp-status"] }),
    queryClient.invalidateQueries({ queryKey: ["settings"] }),
    queryClient.invalidateQueries({ queryKey: ["capability-assignments"] }),
    queryClient.invalidateQueries({ queryKey: ["project-trust"] }),
    queryClient.invalidateQueries({ queryKey: ["listSessionResources"] }),
    queryClient.invalidateQueries({ queryKey: ["bot-skills"] }),
    queryClient.invalidateQueries({ queryKey: ["bot-mcp-status"] }),
    queryClient.invalidateQueries({ queryKey: ["plugin-operator-pages"] }),
    queryClient.invalidateQueries({ queryKey: ["plugin-canvas-views"] }),
  ]);
}
