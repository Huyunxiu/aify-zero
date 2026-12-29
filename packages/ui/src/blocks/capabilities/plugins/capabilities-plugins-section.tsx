import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { getErrorMessage } from "@workspace/shared/errors";
import type { RegistryItemRef, RequestedPin } from "@workspace/shared/plugin";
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
  LayoutGridIcon,
  ListIcon,
  RefreshCwIcon,
  SearchIcon,
  Settings2Icon,
  ShieldOffIcon,
  TriangleAlertIcon,
} from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/transport/orpc";
import { Fragment, useMemo, useState } from "react";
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
import { PluginInstallConfirmDialog } from "./plugin-install-confirm-dialog";
import { PluginLocalLinkDialog } from "./plugin-local-link-dialog";
import { PluginCards } from "./plugin-overview-views";
import type {
  PluginOverviewLayout,
  PluginOverviewOrigin,
  PluginOverviewViewItem,
} from "./plugin-overview-views";
import {
  formatPinLabel,
  invalidatePluginQueries,
  matchesPluginDiagnostic,
  pluginCapabilityOrigin,
  pluginDisplayName,
  resolvePluginHealthState,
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

/** Unified `Plugins` section on the Capabilities Page. */
export function CapabilitiesPluginsSection() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [originFilter, setOriginFilter] = useState<PluginOriginFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [layout, setLayout] = useState<PluginOverviewLayout>("list");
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

  const pluginItems: PluginOverviewViewItem[] = visiblePlugins.map((plugin) => {
    const name = pluginDisplayName(plugin);
    const health = resolvePluginHealthState(plugin, globalDiagnostics);
    const alertCount = globalDiagnostics.filter(
      (item) =>
        item.severity === "alert" && matchesPluginDiagnostic(item, plugin)
    ).length;
    const origin: PluginOverviewOrigin = pluginCapabilityOrigin(plugin);

    return {
      alertCount,
      contributionCount:
        plugin.skills.length + plugin.mcpServers.length + plugin.hooks.length,
      health,
      name,
      onOpen: () => {
        void navigate({
          params: { installId: plugin.record.installId },
          search: alertCount > 0 ? { tab: "diagnostics" } : {},
          to: "/capabilities/plugins/$installId",
        });
      },
      origin,
      pinLabel: formatPinLabel(
        plugin.record.pin,
        t("capabilities.plugins.pinLocal")
      ),
      plugin,
      summary:
        plugin.record.errorSummary ??
        plugin.manifest?.description ??
        plugin.record.canonicalId,
    };
  });

  const renderPluginActions = (
    plugin: PluginOverviewItem,
    name: string,
    compact: boolean
  ) => {
    const configureLabel = t("capabilities.plugins.actions.configure");
    const reloadLabel = t("capabilities.plugins.actions.reload");
    const upgradeLabel = t("capabilities.plugins.actions.upgrade");

    return (
      <>
        {plugin.record.installMode === "builtin" ? null : plugin.record
            .installMode === "local-link" ? (
          <Button
            aria-label={compact ? reloadLabel : undefined}
            disabled={isMutating}
            onClick={() => {
              reloadMutation.mutate(plugin.record.installId);
            }}
            size={compact ? "icon-sm" : "sm"}
            title={compact ? reloadLabel : undefined}
            type="button"
            variant={compact ? "ghost" : "outline"}
          >
            <RefreshCwIcon aria-hidden className="size-3.5" />
            {compact ? null : reloadLabel}
          </Button>
        ) : (
          <Button
            aria-label={compact ? upgradeLabel : undefined}
            disabled={isMutating}
            onClick={() => {
              setUpgradeTarget(plugin);
            }}
            size={compact ? "icon-sm" : "sm"}
            title={compact ? upgradeLabel : undefined}
            type="button"
            variant={compact ? "ghost" : "outline"}
          >
            <ArrowUpRightIcon aria-hidden className="size-3.5" />
            {compact ? null : upgradeLabel}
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
          aria-label={compact ? configureLabel : undefined}
          onClick={() => {
            void navigate({
              params: { installId: plugin.record.installId },
              search: { tab: "config" },
              to: "/capabilities/plugins/$installId",
            });
          }}
          size={compact ? "icon-sm" : "sm"}
          title={compact ? configureLabel : undefined}
          type="button"
          variant="ghost"
        >
          <Settings2Icon aria-hidden className="size-3.5" />
          {compact ? null : configureLabel}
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
      </>
    );
  };

  const installedCanonicalIds = useMemo(
    () => new Set(plugins.map((item) => item.record.canonicalId)),
    [plugins]
  );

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

        <SegmentedControl
          onValueChange={(next) => {
            if (next === "cards" || next === "list") {
              setLayout(next);
            }
          }}
          value={layout}
        >
          <SegmentedControlItem
            aria-label={t("capabilities.plugins.views.cards")}
            className="h-7 sm:h-7"
            title={t("capabilities.plugins.views.cards")}
            value="cards"
          >
            <LayoutGridIcon aria-hidden className="size-4" />
          </SegmentedControlItem>
          <SegmentedControlItem
            aria-label={t("capabilities.plugins.views.list")}
            className="h-7 sm:h-7"
            title={t("capabilities.plugins.views.list")}
            value="list"
          >
            <ListIcon aria-hidden className="size-4" />
          </SegmentedControlItem>
        </SegmentedControl>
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

      {pluginsQuery.isLoading || visiblePlugins.length === 0 ? (
        <SettingGroup>
          <div className="flex h-20 items-center justify-center text-muted-foreground text-sm">
            {pluginsQuery.isLoading
              ? t("capabilities.loading")
              : plugins.length === 0
                ? t("capabilities.plugins.empty")
                : t("capabilities.noMatches")}
          </div>
        </SettingGroup>
      ) : layout === "list" ? (
        <SettingGroup>
          {pluginItems.map((item, index) => (
            <Fragment key={item.plugin.record.installId}>
              {index > 0 ? <SettingSeparator /> : null}
              <SettingItem
                className="transition-colors first:rounded-t-[inherit] last:rounded-b-[inherit] hover:bg-accent/50"
                variant="muted"
              >
                <button
                  className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 text-left focus-visible:rounded-sm focus-visible:outline-1 focus-visible:outline-ring"
                  onClick={item.onOpen}
                  type="button"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={
                        item.plugin.record.enabled
                          ? "font-medium text-sm"
                          : "font-medium text-muted-foreground text-sm"
                      }
                    >
                      {item.name}
                    </span>
                    <CapabilityOriginBadge
                      isLocalDev={
                        item.plugin.record.installMode === "local-link"
                      }
                      origin={item.origin}
                    />
                    <span className="font-mono text-muted-foreground text-xs">
                      {item.pinLabel}
                    </span>
                    <PluginHealthBadge health={item.health} />
                    {item.alertCount > 0 ? (
                      <span className="inline-flex items-center gap-1 text-warning text-xs tabular-nums">
                        <TriangleAlertIcon aria-hidden className="size-3.5" />
                        {t("capabilities.plugins.counts.diagnostics", {
                          count: item.alertCount,
                        })}
                      </span>
                    ) : null}
                  </div>
                  <span className="line-clamp-1 text-muted-foreground text-xs">
                    {item.summary}
                    {" · "}
                    {t("capabilities.plugins.counts.contributions", {
                      count: item.contributionCount,
                    })}
                  </span>
                </button>

                <SettingItemActions className="flex shrink-0 items-center gap-1.5">
                  {renderPluginActions(item.plugin, item.name, false)}
                </SettingItemActions>
              </SettingItem>
            </Fragment>
          ))}
        </SettingGroup>
      ) : (
        <PluginCards
          items={pluginItems}
          renderActions={(item) =>
            renderPluginActions(item.plugin, item.name, true)
          }
        />
      )}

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
          void navigate({
            params: { installId },
            search: { tab: "config" },
            to: "/capabilities/plugins/$installId",
          });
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
          void navigate({
            params: { installId: linked.record.installId },
            search: { tab: "config" },
            to: "/capabilities/plugins/$installId",
          });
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
