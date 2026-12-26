import { createFileRoute } from "@tanstack/react-router";
import type { CapabilityScope } from "@workspace/shared/plugin";
import { CapabilitiesPluginsSection } from "@workspace/ui/blocks/capabilities/plugins/capabilities-plugins-section";
import type { PluginDrawerTab } from "@workspace/ui/blocks/capabilities/plugins/plugin-drawer";

type PluginsRouteSearch = {
  readonly plugin?: string;
  readonly canonicalId?: string;
  readonly tab?: PluginDrawerTab;
  readonly scope?: CapabilityScope;
  readonly botId?: string;
  readonly projectId?: string;
};

function parsePluginsSearch(raw: Record<string, unknown>): PluginsRouteSearch {
  const plugin =
    typeof raw.plugin === "string" && raw.plugin.length > 0
      ? raw.plugin
      : undefined;
  const canonicalId =
    typeof raw.canonicalId === "string" && raw.canonicalId.length > 0
      ? raw.canonicalId
      : undefined;
  const tab =
    raw.tab === "config" ||
    raw.tab === "components" ||
    raw.tab === "diagnostics"
      ? raw.tab
      : undefined;
  const scope =
    raw.scope === "operator" || raw.scope === "bot" || raw.scope === "project"
      ? raw.scope
      : undefined;
  const botId =
    typeof raw.botId === "string" && raw.botId.length > 0
      ? raw.botId
      : undefined;
  const projectId =
    typeof raw.projectId === "string" && raw.projectId.length > 0
      ? raw.projectId
      : undefined;
  return {
    ...(plugin === undefined ? {} : { plugin }),
    ...(canonicalId === undefined ? {} : { canonicalId }),
    ...(tab === undefined ? {} : { tab }),
    ...(scope === undefined ? {} : { scope }),
    ...(botId === undefined ? {} : { botId }),
    ...(projectId === undefined ? {} : { projectId }),
  };
}

function CapabilitiesPluginsRoute() {
  const rawSearch: Record<string, unknown> = Route.useSearch();
  const search = parsePluginsSearch(rawSearch);
  return (
    <CapabilitiesPluginsSection
      initialBotId={search.botId}
      initialCanonicalId={search.canonicalId}
      initialPluginId={search.plugin}
      initialProjectId={search.projectId}
      initialScope={search.scope}
      initialTab={search.tab}
    />
  );
}

export const Route = createFileRoute("/_shell/capabilities/plugins")({
  validateSearch: parsePluginsSearch,
  component: CapabilitiesPluginsRoute,
});
