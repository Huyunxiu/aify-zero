import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { getErrorMessage } from "@workspace/shared/errors";
import type {
  CapabilityScope,
  RegistryItemRef,
  RequestedPin,
} from "@workspace/shared/plugin";
import { Button } from "@workspace/ui/components/button";
import { Input } from "@workspace/ui/components/input";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { Switch } from "@workspace/ui/components/switch";
import { toast } from "@workspace/ui/components/toast";
import {
  ArrowUpRightIcon,
  FolderPlusIcon,
  GlobeIcon,
  RefreshCwIcon,
  SearchIcon,
  Settings2Icon,
  ShieldOffIcon,
  TriangleAlertIcon,
} from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/orpc";
import { Fragment, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  SettingGroup,
  SettingItem,
  SettingItemActions,
  SettingSeparator,
} from "../../settings/setting-frame";
import {
  computeNextBotPluginsConfig,
  isBotUsingPlugin,
} from "../bot-assignment";
import {
  BotAssignmentPopover,
  useCapabilityBotToggle,
} from "../bot-assignment-popover";
import { CapabilityOriginBadge, PluginHealthBadge } from "./plugin-badges";
import { PluginDrawer, resolvePluginHealthState } from "./plugin-drawer";
import type { PluginDrawerTab } from "./plugin-drawer";
import { PluginInstallConfirmDialog } from "./plugin-install-confirm-dialog";
import { PluginLocalLinkDialog } from "./plugin-local-link-dialog";
import {
  formatPinLabel,
  invalidatePluginQueries,
  matchesPluginDiagnostic,
  pluginCapabilityOrigin,
  pluginDisplayName,
} from "./plugin-queries";
import type {
  InstallPlanPreview,
  PluginOverviewItem,
  WorkspaceTrustStatus,
} from "./plugin-queries";
import { PluginRegistryDialog } from "./plugin-registry-dialog";
import { PluginUninstallDialog } from "./plugin-uninstall-dialog";
import { PluginUpgradeDialog } from "./plugin-upgrade-dialog";
import {
  WorkspaceTrustBanner,
  WorkspaceTrustDialog,
} from "./workspace-trust-dialog";

export type PluginOriginFilter = "all" | "builtin" | "plugin" | "registry";

/** Filter installed Plugins and standalone Registry Items by origin and free-text query. */
export function filterInstalledPlugins(
  plugins: readonly PluginOverviewItem[],
  originFilter: PluginOriginFilter,
  searchQuery: string
): PluginOverviewItem[] {
  const needle = searchQuery.trim().toLocaleLowerCase();
  return plugins.filter((item) => {
    const origin = pluginCapabilityOrigin(item);
    if (originFilter !== "all" && origin !== originFilter) {
      return false;
    }
    if (needle === "") {
      return true;
    }
    const text = [
      pluginDisplayName(item),
      item.record.canonicalId,
      item.manifest?.description ?? "",
      item.record.localPath ?? "",
    ]
      .join(" ")
      .toLocaleLowerCase();
    return text.includes(needle);
  });
}

export type CapabilitiesPluginsSectionProps = {
  readonly initialPluginId?: string;
  /** Canonical id of a repository-local Plugin that has no Install Record. */
  readonly initialCanonicalId?: string;
  readonly initialTab?: PluginDrawerTab;
  readonly initialScope?: CapabilityScope;
  readonly initialBotId?: string;
  readonly initialProjectId?: string;
};

/** Unified `Plugins` section on the Capabilities Page with right-hand `Sheet` Drawer. */
export function CapabilitiesPluginsSection({
  initialPluginId,
  initialCanonicalId,
  initialTab = "config",
  initialScope = "operator",
  initialBotId,
  initialProjectId,
}: CapabilitiesPluginsSectionProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const [originFilter, setOriginFilter] = useState<PluginOriginFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [drawerPluginId, setDrawerPluginId] = useState<string | null>(
    initialPluginId ?? null
  );
  const [repoLocalCanonicalId, setRepoLocalCanonicalId] = useState<
    string | undefined
  >(initialCanonicalId);
  const [drawerTab, setDrawerTab] = useState<PluginDrawerTab>(initialTab);
  const [drawerScope, setDrawerScope] = useState<CapabilityScope>(initialScope);
  const [drawerBotId, setDrawerBotId] = useState<string | undefined>(
    initialBotId
  );
  const [drawerProjectId, setDrawerProjectId] = useState<string | undefined>(
    initialProjectId
  );
  const [storeOpen, setStoreOpen] = useState(false);
  const [localLinkOpen, setLocalLinkOpen] = useState(false);
  const [upgradeTarget, setUpgradeTarget] = useState<PluginOverviewItem | null>(
    null
  );
  const [uninstallTarget, setUninstallTarget] =
    useState<PluginOverviewItem | null>(null);
  const [pendingInstall, setPendingInstall] = useState<{
    readonly item: RegistryItemRef;
    readonly pin?: RequestedPin;
    readonly displayName?: string;
  } | null>(null);
  const [installPreview, setInstallPreview] =
    useState<InstallPlanPreview | null>(null);
  const [reviewTrustTarget, setReviewTrustTarget] = useState<{
    readonly projectName: string;
    readonly trust: WorkspaceTrustStatus;
  } | null>(null);

  useEffect(() => {
    if (initialPluginId) {
      setRepoLocalCanonicalId(undefined);
      setDrawerPluginId(initialPluginId);
      setDrawerTab(initialTab);
      setDrawerScope(initialScope);
      if (initialBotId) {
        setDrawerBotId(initialBotId);
      }
      if (initialProjectId) {
        setDrawerProjectId(initialProjectId);
      }
    } else if (initialCanonicalId) {
      setDrawerPluginId(null);
      setRepoLocalCanonicalId(initialCanonicalId);
      setDrawerTab(initialTab);
      setDrawerScope(initialScope);
      if (initialBotId) {
        setDrawerBotId(initialBotId);
      }
      if (initialProjectId) {
        setDrawerProjectId(initialProjectId);
      }
    }
  }, [
    initialPluginId,
    initialCanonicalId,
    initialTab,
    initialScope,
    initialBotId,
    initialProjectId,
  ]);

  const canonicalIdRefPreview = useMemo(
    () => (repoLocalCanonicalId === undefined ? null : repoLocalCanonicalId),
    [repoLocalCanonicalId]
  );

  const pluginsQuery = useQuery({
    queryKey: ["plugins"],
    queryFn: async () => await client.plugin.list(),
  });

  const diagnosticsQuery = useQuery({
    queryKey: ["plugin-diagnostics-global"],
    queryFn: async () => await client.plugin.diagnosticsGlobal(),
  });

  const settingsQuery = useQuery({
    queryKey: ["settings"],
    queryFn: async () => await client.setting.get(),
  });

  const assignmentsQuery = useQuery({
    queryKey: ["capability-assignments"],
    queryFn: async () => await client.bot.listCapabilityAssignments(),
  });

  const projectsQuery = useQuery({
    queryKey: ["list_projects"],
    queryFn: async () => await client.project.list(),
  });

  const projects = useMemo(
    () => projectsQuery.data?.projects ?? [],
    [projectsQuery.data?.projects]
  );

  const trustQueries = useQueries({
    queries: projects.map((project) => ({
      queryKey: ["project-trust", project.id],
      queryFn: async () =>
        await client.project.inspectTrust({ projectId: project.id }),
    })),
  });

  const pendingTrustEntries = useMemo(() => {
    const entries: {
      readonly projectName: string;
      readonly trust: WorkspaceTrustStatus;
    }[] = [];
    for (let i = 0; i < projects.length; i += 1) {
      const project = projects[i];
      const trust = trustQueries[i]?.data;
      if (
        project &&
        trust &&
        trust.effectiveState !== "not-required" &&
        trust.effectiveState !== "trusted"
      ) {
        entries.push({ projectName: project.name, trust });
      }
    }
    return entries;
  }, [projects, trustQueries]);

  const toggleEnabledMutation = useMutation({
    mutationFn: async (input: { installId: string; enabled: boolean }) =>
      await client.plugin.setEnabled(input),
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const reloadMutation = useMutation({
    mutationFn: async (installId: string) =>
      await client.plugin.reload({ installId }),
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const reloadAllMutation = useMutation({
    mutationFn: async () => await client.plugin.reloadAll(),
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const hooksKillSwitchMutation = useMutation({
    mutationFn: async (pluginHooksEnabled: boolean) =>
      await client.setting.update({ pluginHooksEnabled }),
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const previewInstallMutation = useMutation({
    mutationFn: async (input: { item: RegistryItemRef; pin?: RequestedPin }) =>
      await client.plugin.previewInstall(input),
    onSuccess: (preview) => {
      setInstallPreview(preview);
    },
    onError: (error: unknown) => {
      setPendingInstall(null);
      setInstallPreview(null);
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const plugins = useMemo(
    () => pluginsQuery.data?.items ?? [],
    [pluginsQuery.data?.items]
  );
  const globalDiagnostics = diagnosticsQuery.data?.items ?? [];
  const bots = assignmentsQuery.data?.bots ?? [];
  const pluginHooksEnabled = settingsQuery.data?.pluginHooksEnabled ?? true;

  const { busyBotIds, toggle: toggleBot } = useCapabilityBotToggle({
    botQueryKey: "plugin-diagnostics-context",
    save: async (installId, bot, checked) => {
      const target = plugins.find((p) => p.record.installId === installId);
      const { plugins: nextPlugins } = computeNextBotPluginsConfig(
        bot.plugins,
        installId,
        checked,
        target?.record.defaultForAllBots ?? true
      );
      await client.bot.update({ botId: bot.id, plugins: nextPlugins });
      return {};
    },
  });

  const visiblePlugins = filterInstalledPlugins(
    plugins,
    originFilter,
    searchQuery
  );
  const builtinOriginCount = plugins.filter(
    (item) => pluginCapabilityOrigin(item) === "builtin"
  ).length;
  const pluginOriginCount = plugins.filter(
    (item) => pluginCapabilityOrigin(item) === "plugin"
  ).length;
  const registryOriginCount = plugins.filter(
    (item) => pluginCapabilityOrigin(item) === "registry"
  ).length;
  const installedCanonicalIds = useMemo(
    () => new Set(plugins.map((item) => item.record.canonicalId)),
    [plugins]
  );

  const drawerPlugin =
    drawerPluginId === null
      ? null
      : (plugins.find((item) => item.record.installId === drawerPluginId) ??
        null);

  const isMutating =
    toggleEnabledMutation.isPending ||
    reloadMutation.isPending ||
    reloadAllMutation.isPending;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto flex min-w-0 flex-wrap items-center gap-2">
          <SegmentedControl
            onValueChange={(next) => {
              if (
                next === "all" ||
                next === "builtin" ||
                next === "plugin" ||
                next === "registry"
              ) {
                setOriginFilter(next);
              }
            }}
            size="sm"
            value={originFilter}
          >
            {(["all", "builtin", "plugin", "registry"] as const).map(
              (filter) => {
                const count =
                  filter === "all"
                    ? plugins.length
                    : filter === "builtin"
                      ? builtinOriginCount
                      : filter === "plugin"
                        ? pluginOriginCount
                        : registryOriginCount;
                return (
                  <SegmentedControlItem key={filter} value={filter}>
                    {t(`capabilities.plugins.filters.${filter}`)}
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {count}
                    </span>
                  </SegmentedControlItem>
                );
              }
            )}
          </SegmentedControl>
        </div>

        <div className="relative w-48 lg:w-56">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label={t("capabilities.plugins.search")}
            className="h-8 pl-8 text-sm"
            onChange={(event) => {
              setSearchQuery(event.target.value);
            }}
            placeholder={t("capabilities.plugins.search")}
            value={searchQuery}
          />
        </div>

        <label className="inline-flex h-8 items-center gap-2 rounded-md border border-border bg-card px-2.5 text-xs">
          <span className="font-medium text-foreground">
            {t("capabilities.plugins.hooksKillSwitch.label")}
          </span>
          <Switch
            aria-label={t("capabilities.plugins.hooksKillSwitch.label")}
            checked={pluginHooksEnabled}
            disabled={hooksKillSwitchMutation.isPending}
            onCheckedChange={(checked) => {
              hooksKillSwitchMutation.mutate(checked);
            }}
            size="sm"
          />
        </label>

        <Button
          loading={reloadAllMutation.isPending}
          onClick={() => {
            reloadAllMutation.mutate();
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          <RefreshCwIcon aria-hidden className="size-3.5" />
          {t("capabilities.plugins.actions.reloadAll")}
        </Button>

        <Button
          onClick={() => {
            setLocalLinkOpen(true);
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          <FolderPlusIcon aria-hidden className="size-3.5" />
          {t("capabilities.plugins.actions.addLocal")}
        </Button>

        <Button
          onClick={() => {
            setStoreOpen(true);
          }}
          size="sm"
          type="button"
        >
          <GlobeIcon aria-hidden className="size-3.5" />
          {t("capabilities.plugins.actions.browseStore")}
        </Button>
      </div>

      {!pluginHooksEnabled ? (
        <output className="flex items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-warning text-xs">
          <ShieldOffIcon aria-hidden className="size-3.5 shrink-0" />
          <span>
            {t("capabilities.plugins.hooksKillSwitch.disabledNotice")}
          </span>
        </output>
      ) : null}

      {pendingTrustEntries.map((entry) => (
        <WorkspaceTrustBanner
          key={entry.trust.projectId}
          onReview={() => {
            setReviewTrustTarget(entry);
          }}
          projectName={entry.projectName}
          trust={entry.trust}
        />
      ))}

      <SettingGroup>
        {pluginsQuery.isLoading ? (
          <div className="flex h-20 items-center justify-center text-muted-foreground text-sm">
            {t("capabilities.loading")}
          </div>
        ) : visiblePlugins.length === 0 ? (
          <div className="flex h-20 items-center justify-center text-muted-foreground text-sm">
            {plugins.length === 0
              ? t("capabilities.plugins.empty")
              : t("capabilities.noMatches")}
          </div>
        ) : (
          visiblePlugins.map((plugin, index) => {
            const name = pluginDisplayName(plugin);
            const health = resolvePluginHealthState(plugin, globalDiagnostics);
            const alertCount = globalDiagnostics.filter(
              (item) =>
                item.severity === "alert" &&
                matchesPluginDiagnostic(item, plugin)
            ).length;
            const contributionCount =
              plugin.skills.length +
              plugin.mcpServers.length +
              plugin.hooks.length;

            return (
              <Fragment key={plugin.record.installId}>
                {index > 0 ? <SettingSeparator /> : null}
                <SettingItem
                  className="transition-colors hover:bg-accent/50"
                  variant="muted"
                >
                  <button
                    className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 text-left focus-visible:rounded-sm focus-visible:outline-1 focus-visible:outline-ring"
                    onClick={() => {
                      setDrawerPluginId(plugin.record.installId);
                      setDrawerTab(alertCount > 0 ? "diagnostics" : "config");
                    }}
                    type="button"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={
                          plugin.record.enabled
                            ? "font-medium text-sm"
                            : "font-medium text-muted-foreground text-sm"
                        }
                      >
                        {name}
                      </span>
                      <CapabilityOriginBadge
                        isLocalDev={plugin.record.installMode === "local-link"}
                        origin={pluginCapabilityOrigin(plugin)}
                      />
                      <span className="font-mono text-muted-foreground text-xs">
                        {formatPinLabel(
                          plugin.record.pin,
                          t("capabilities.plugins.pinLocal")
                        )}
                      </span>
                      <PluginHealthBadge health={health} />
                      {alertCount > 0 ? (
                        <span className="inline-flex items-center gap-1 text-warning text-xs tabular-nums">
                          <TriangleAlertIcon aria-hidden className="size-3.5" />
                          {t("capabilities.plugins.counts.diagnostics", {
                            count: alertCount,
                          })}
                        </span>
                      ) : null}
                    </div>
                    <span className="line-clamp-1 text-muted-foreground text-xs">
                      {plugin.record.errorSummary ??
                        plugin.manifest?.description ??
                        plugin.record.canonicalId}
                      {" · "}
                      {t("capabilities.plugins.counts.contributions", {
                        count: contributionCount,
                      })}
                    </span>
                  </button>

                  <SettingItemActions className="flex shrink-0 items-center gap-1.5">
                    {plugin.record.installMode === "builtin" ? null : plugin
                        .record.installMode === "local-link" ? (
                      <Button
                        disabled={isMutating}
                        onClick={() => {
                          reloadMutation.mutate(plugin.record.installId);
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
                          setUpgradeTarget(plugin);
                        }}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        <ArrowUpRightIcon aria-hidden className="size-3.5" />
                        {t("capabilities.plugins.actions.upgrade")}
                      </Button>
                    )}

                    <BotAssignmentPopover
                      bots={bots}
                      busyBotIds={busyBotIds}
                      isAllMode={(bot) => bot.plugins?.mode === "all"}
                      isUsing={(bot) =>
                        isBotUsingPlugin(
                          bot.plugins,
                          plugin.record.installId,
                          plugin.record.defaultForAllBots,
                          plugin.record.installedBy
                        )
                      }
                      label={`${t("capabilities.bots.assignTitle")} ${name}`}
                      onToggle={(bot, checked) => {
                        void toggleBot(plugin.record.installId, bot, checked);
                      }}
                    />

                    <Button
                      onClick={() => {
                        setDrawerPluginId(plugin.record.installId);
                        setDrawerTab("config");
                      }}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      <Settings2Icon aria-hidden className="size-3.5" />
                      {t("capabilities.plugins.actions.configure")}
                    </Button>

                    <Switch
                      aria-label={t("capabilities.plugins.enableLabel", {
                        name,
                      })}
                      checked={plugin.record.enabled}
                      disabled={isMutating}
                      onCheckedChange={(enabled) => {
                        toggleEnabledMutation.mutate({
                          installId: plugin.record.installId,
                          enabled,
                        });
                      }}
                    />
                  </SettingItemActions>
                </SettingItem>
              </Fragment>
            );
          })
        )}
      </SettingGroup>

      <PluginDrawer
        bots={bots}
        globalDiagnostics={globalDiagnostics}
        initialBotId={drawerBotId}
        initialProjectId={drawerProjectId}
        initialScope={drawerScope}
        initialTab={drawerTab}
        isMutating={isMutating}
        onOpenChange={(open) => {
          if (!open) {
            setDrawerPluginId(null);
            setRepoLocalCanonicalId(undefined);
          }
        }}
        onReload={(installId) => {
          reloadMutation.mutate(installId);
        }}
        onRequestUninstall={(target) => {
          setUninstallTarget(target);
        }}
        onRequestUpgrade={(target) => {
          setUpgradeTarget(target);
        }}
        onToggleEnabled={(installId, enabled) => {
          toggleEnabledMutation.mutate({ installId, enabled });
        }}
        open={
          drawerPlugin !== null ||
          (canonicalIdRefPreview !== null && canonicalIdRefPreview.length > 0)
        }
        plugin={drawerPlugin}
        projects={projects}
        repoLocalCanonicalId={canonicalIdRefPreview ?? undefined}
      />

      <PluginRegistryDialog
        installedCanonicalIds={installedCanonicalIds}
        onOpenChange={setStoreOpen}
        onRequestInstall={(request) => {
          setStoreOpen(false);
          setPendingInstall(request);
          setInstallPreview(null);
          previewInstallMutation.mutate({
            item: request.item,
            ...(request.pin === undefined ? {} : { pin: request.pin }),
          });
        }}
        open={storeOpen}
      />

      <PluginInstallConfirmDialog
        bots={bots}
        displayName={pendingInstall?.displayName}
        isPreviewLoading={previewInstallMutation.isPending}
        item={pendingInstall?.item ?? null}
        onInstalled={(installId) => {
          setStoreOpen(false);
          setDrawerPluginId(installId);
          setDrawerTab("config");
        }}
        onOpenChange={(open) => {
          if (!open) {
            setPendingInstall(null);
            setInstallPreview(null);
          }
        }}
        open={pendingInstall !== null}
        pin={pendingInstall?.pin}
        preview={installPreview}
      />

      <PluginLocalLinkDialog
        onLinked={(linked) => {
          setDrawerPluginId(linked.record.installId);
          setDrawerTab("config");
        }}
        onOpenChange={setLocalLinkOpen}
        open={localLinkOpen}
      />

      <PluginUpgradeDialog
        onOpenChange={(open) => {
          if (!open) {
            setUpgradeTarget(null);
          }
        }}
        open={upgradeTarget !== null}
        plugin={upgradeTarget}
      />

      <PluginUninstallDialog
        onOpenChange={(open) => {
          if (!open) {
            setUninstallTarget(null);
          }
        }}
        onUninstalled={(removedId) => {
          if (drawerPluginId === removedId) {
            setDrawerPluginId(null);
          }
        }}
        open={uninstallTarget !== null}
        plugin={uninstallTarget}
      />

      <WorkspaceTrustDialog
        onOpenChange={(open) => {
          if (!open) {
            setReviewTrustTarget(null);
          }
        }}
        open={reviewTrustTarget !== null}
        projectName={reviewTrustTarget?.projectName ?? ""}
        trust={reviewTrustTarget?.trust ?? null}
      />
    </div>
  );
}
