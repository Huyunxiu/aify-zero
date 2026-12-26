import { useQuery } from "@tanstack/react-query";
import type {
  CapabilityScope,
  PluginDiagnosticItem,
} from "@workspace/shared/plugin";
import { Button } from "@workspace/ui/components/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet";
import { Switch } from "@workspace/ui/components/switch";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui/components/tabs";
import {
  ArrowUpRightIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/orpc";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { CapabilityOriginBadge, PluginHealthBadge } from "./plugin-badges";
import type { PluginHealthState } from "./plugin-badges";
import { PluginComponentsTab } from "./plugin-components-tab";
import { PluginConfigTab } from "./plugin-config-tab";
import type { PluginScopeOption } from "./plugin-config-tab";
import { PluginDiagnosticsTab } from "./plugin-diagnostics-tab";
import {
  formatPinLabel,
  matchesPluginDiagnostic,
  pluginCapabilityOrigin,
  pluginDisplayName,
} from "./plugin-queries";
import type { PluginOverviewItem } from "./plugin-queries";

export type PluginDrawerTab = "config" | "components" | "diagnostics";

export type PluginDrawerProps = {
  readonly plugin: PluginOverviewItem | null;
  /**
   * Canonical id for a repository-local Plugin that has no Install Record.
   * When set, the drawer opens the Config & Secrets tab for that id alone.
   */
  readonly repoLocalCanonicalId?: string;
  readonly open: boolean;
  readonly initialTab?: PluginDrawerTab;
  readonly initialScope?: CapabilityScope;
  readonly initialBotId?: string;
  readonly initialProjectId?: string;
  readonly bots: readonly PluginScopeOption[];
  readonly projects: readonly PluginScopeOption[];
  readonly globalDiagnostics: readonly PluginDiagnosticItem[];
  readonly contextDiagnostics?: readonly PluginDiagnosticItem[];
  readonly isMutating?: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onToggleEnabled: (installId: string, enabled: boolean) => void;
  readonly onReload: (installId: string) => void;
  readonly onRequestUpgrade: (plugin: PluginOverviewItem) => void;
  readonly onRequestUninstall: (plugin: PluginOverviewItem) => void;
};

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

/** Right-hand `Sheet` inspector for one installed Plugin or standalone Registry Item. */
export function PluginDrawer({
  plugin,
  repoLocalCanonicalId,
  open,
  initialTab = "config",
  initialScope = "operator",
  initialBotId,
  initialProjectId,
  bots,
  projects,
  globalDiagnostics,
  contextDiagnostics = [],
  isMutating = false,
  onOpenChange,
  onToggleEnabled,
  onReload,
  onRequestUpgrade,
  onRequestUninstall,
}: PluginDrawerProps) {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<PluginDrawerTab>(initialTab);
  const [scope, setScope] = useState<CapabilityScope>(initialScope);
  const [botId, setBotId] = useState<string | undefined>(
    initialBotId ?? bots[0]?.id
  );
  const [projectId, setProjectId] = useState<string | undefined>(
    initialProjectId ?? projects[0]?.id
  );

  // Reset tab and scope only when opening or switching plugins (never on background query refetches).
  useEffect(() => {
    if (!open) {
      return;
    }
    setActiveTab(initialTab);
    setScope(initialScope);
    if (initialBotId) {
      setBotId(initialBotId);
    }
    if (initialProjectId) {
      setProjectId(initialProjectId);
    }
  }, [
    open,
    plugin?.record.installId,
    initialTab,
    initialScope,
    initialBotId,
    initialProjectId,
  ]);

  // Seed default Bot/Project selection lazily when lists arrive without disturbing activeTab or scope.
  const firstBotId = bots[0]?.id;
  const firstProjectId = projects[0]?.id;
  useEffect(() => {
    setBotId((prev) => prev ?? firstBotId);
  }, [firstBotId]);
  useEffect(() => {
    setProjectId((prev) => prev ?? firstProjectId);
  }, [firstProjectId]);

  const shouldQueryContextDiagnostics =
    open &&
    repoLocalCanonicalId === undefined &&
    plugin !== null &&
    contextDiagnostics.length === 0 &&
    Boolean(botId || projectId);

  const liveContextDiagnosticsQuery = useQuery({
    queryKey: ["plugin-diagnostics-context", "", botId ?? "", projectId ?? ""],
    enabled: shouldQueryContextDiagnostics,
    queryFn: async () =>
      await client.plugin.diagnosticsContext({
        ...(botId ? { botId } : {}),
        ...(projectId ? { projectId } : {}),
      }),
  });

  const resolvedContextDiagnostics =
    contextDiagnostics.length > 0
      ? contextDiagnostics
      : (liveContextDiagnosticsQuery.data?.items ?? []);

  const health = plugin
    ? resolvePluginHealthState(plugin, globalDiagnostics)
    : "active";
  const componentCount = plugin
    ? plugin.skills.length + plugin.mcpServers.length + plugin.hooks.length
    : 0;
  const alertCount = plugin
    ? globalDiagnostics.filter(
        (item) =>
          item.severity === "alert" && matchesPluginDiagnostic(item, plugin)
      ).length
    : 0;

  if (repoLocalCanonicalId !== undefined) {
    return (
      <Sheet
        onOpenChange={onOpenChange}
        open={open && repoLocalCanonicalId.length > 0}
      >
        <SheetContent
          className="flex w-full flex-col gap-0 p-0 sm:max-w-xl"
          side="right"
        >
          <SheetHeader className="gap-2 border-b border-border pr-12">
            <div className="flex flex-wrap items-center gap-2">
              <SheetTitle>{repoLocalCanonicalId}</SheetTitle>
              <CapabilityOriginBadge isLocalDev={false} origin="plugin" />
            </div>
            <SheetDescription className="font-mono text-xs">
              {t("capabilities.plugins.context.projectPluginsTitle")}
            </SheetDescription>
          </SheetHeader>
          <div className="scroll-fade min-h-0 flex-1 overflow-y-auto p-4">
            <PluginConfigTab
              botId={botId}
              bots={bots}
              canonicalId={repoLocalCanonicalId}
              onBotIdChange={setBotId}
              onProjectIdChange={setProjectId}
              onScopeChange={setScope}
              plugin={
                plugin ??
                ({
                  record: {
                    installId: "",
                    canonicalId: repoLocalCanonicalId,
                    installMode: "local-link",
                    enabled: true,
                    pin: {},
                  },
                  manifest: null,
                  skills: [],
                  mcpServers: [],
                  hooks: [],
                  warnings: [],
                  componentDiagnostics: [],
                } as unknown as PluginOverviewItem)
              }
              projectId={projectId}
              projects={projects}
              scope={scope}
            />
          </div>
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <Sheet onOpenChange={onOpenChange} open={open && plugin !== null}>
      <SheetContent
        className="flex w-full flex-col gap-0 p-0 sm:max-w-xl"
        side="right"
      >
        {plugin === null ? null : (
          <>
            <SheetHeader className="gap-2 border-b border-border pr-12">
              <div className="flex flex-wrap items-center gap-2">
                <SheetTitle>{pluginDisplayName(plugin)}</SheetTitle>
                <CapabilityOriginBadge
                  isLocalDev={plugin.record.installMode === "local-link"}
                  origin={pluginCapabilityOrigin(plugin)}
                />
                <PluginHealthBadge health={health} />
              </div>

              <SheetDescription className="font-mono text-xs">
                {plugin.record.canonicalId} ·{" "}
                {formatPinLabel(
                  plugin.record.pin,
                  t("capabilities.plugins.pinLocal")
                )}
                {plugin.record.localPath ? ` · ${plugin.record.localPath}` : ""}
              </SheetDescription>

              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                {plugin.record.installMode === "builtin" ? null : plugin.record
                    .installMode === "local-link" ? (
                  <Button
                    disabled={isMutating}
                    onClick={() => {
                      onReload(plugin.record.installId);
                    }}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    <RefreshCwIcon aria-hidden className="size-3.5" />
                    {t("capabilities.plugins.actions.reload")}
                  </Button>
                ) : (
                  <Button
                    disabled={isMutating}
                    onClick={() => {
                      onRequestUpgrade(plugin);
                    }}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    <ArrowUpRightIcon aria-hidden className="size-3.5" />
                    {t("capabilities.plugins.actions.upgrade")}
                  </Button>
                )}

                {plugin.record.installMode === "builtin" ? null : (
                  <Button
                    disabled={isMutating}
                    onClick={() => {
                      onRequestUninstall(plugin);
                    }}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    <Trash2Icon aria-hidden className="size-3.5" />
                    {t("capabilities.plugins.actions.uninstall")}
                  </Button>
                )}

                <div className="ml-auto flex items-center gap-2">
                  <Switch
                    aria-label={t("capabilities.plugins.enableLabel", {
                      name: pluginDisplayName(plugin),
                    })}
                    checked={plugin.record.enabled}
                    disabled={isMutating}
                    onCheckedChange={(checked) => {
                      onToggleEnabled(plugin.record.installId, checked);
                    }}
                  />
                </div>
              </div>
            </SheetHeader>

            <Tabs
              className="flex min-h-0 flex-1 flex-col"
              onValueChange={(next) => {
                if (
                  next === "config" ||
                  next === "components" ||
                  next === "diagnostics"
                ) {
                  setActiveTab(next);
                }
              }}
              value={activeTab}
            >
              <div className="border-b border-border px-4 pt-1">
                <TabsList variant="line">
                  <TabsTrigger value="config">
                    {t("capabilities.plugins.drawer.tabs.config")}
                  </TabsTrigger>
                  <TabsTrigger value="components">
                    {t("capabilities.plugins.drawer.tabs.components")}
                    <span className="ml-1 text-muted-foreground text-xs tabular-nums">
                      {componentCount}
                    </span>
                  </TabsTrigger>
                  <TabsTrigger value="diagnostics">
                    {t("capabilities.plugins.drawer.tabs.diagnostics")}
                    {alertCount > 0 ? (
                      <span className="ml-1 text-warning text-xs tabular-nums">
                        {alertCount}
                      </span>
                    ) : null}
                  </TabsTrigger>
                </TabsList>
              </div>

              <div className="scroll-fade min-h-0 flex-1 overflow-y-auto p-4">
                <TabsContent value="config">
                  <PluginConfigTab
                    botId={botId}
                    bots={bots}
                    onBotIdChange={setBotId}
                    onProjectIdChange={setProjectId}
                    onScopeChange={setScope}
                    plugin={plugin}
                    projectId={projectId}
                    projects={projects}
                    scope={scope}
                  />
                </TabsContent>

                <TabsContent value="components">
                  <PluginComponentsTab
                    globalDiagnostics={globalDiagnostics}
                    plugin={plugin}
                  />
                </TabsContent>

                <TabsContent value="diagnostics">
                  <PluginDiagnosticsTab
                    contextDiagnostics={resolvedContextDiagnostics}
                    globalDiagnostics={globalDiagnostics}
                    onOpenConfigTab={(nextScope, nextScopeId) => {
                      if (nextScope) {
                        setScope(nextScope);
                        if (nextScope === "bot" && nextScopeId) {
                          setBotId(nextScopeId);
                        }
                        if (nextScope === "project" && nextScopeId) {
                          setProjectId(nextScopeId);
                        }
                      }
                      setActiveTab("config");
                    }}
                    onOpenUpgrade={() => {
                      onRequestUpgrade(plugin);
                    }}
                    plugin={plugin}
                  />
                </TabsContent>
              </div>
            </Tabs>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
