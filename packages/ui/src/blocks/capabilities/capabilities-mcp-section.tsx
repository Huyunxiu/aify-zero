import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { McpServerStatus } from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Input } from "@workspace/ui/components/input";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { Switch } from "@workspace/ui/components/switch";
import { toast } from "@workspace/ui/components/toast";
import {
  ArrowUpRightIcon,
  ExternalLinkIcon,
  KeyRound,
  LogOut,
  PencilIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  Settings2Icon,
  Trash2Icon,
} from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/orpc";
import { cn } from "@workspace/ui/lib/utils";
import { Fragment, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  McpServerManager,
  STATUS_DOT,
  STATUS_LABEL_KEY,
} from "../mcp/mcp-server-manager";
import type { McpServerRow } from "../mcp/mcp-server-manager";
import {
  SettingGroup,
  SettingGroupHeader,
  SettingGroupTitle,
  SettingItem,
  SettingItemActions,
  SettingItemContent,
  SettingItemTitle,
  SettingSeparator,
} from "../settings/setting-frame";
import {
  computeNextBotMcpConfig,
  computeNextBotPluginsConfig,
  isBotUsingGlobalMcp,
  isBotUsingPlugin,
} from "./bot-assignment";
import {
  BotAssignmentPopover,
  useCapabilityBotToggle,
} from "./bot-assignment-popover";
import { CapabilityOriginBadge } from "./plugins/plugin-badges";
import { PluginDrawer } from "./plugins/plugin-drawer";
import {
  invalidatePluginQueries,
  pluginDisplayName,
} from "./plugins/plugin-queries";
import type { PluginOverviewItem } from "./plugins/plugin-queries";
import { PluginUninstallDialog } from "./plugins/plugin-uninstall-dialog";
import { PluginUpgradeDialog } from "./plugins/plugin-upgrade-dialog";

export type McpOriginFilter = "all" | "host" | "registry" | "plugin";

export type ManagedMcpRow = {
  readonly serverId: string;
  readonly serverKey: string;
  readonly runtimeName: string;
  readonly transportType: "stdio" | "http" | "sse";
  readonly exposure: "deferred" | "direct";
  readonly recommendedExposure?: "direct";
  readonly disabled: boolean;
  readonly origin: "registry" | "plugin";
  readonly isLocalDev: boolean;
  readonly ownerName: string;
  readonly plugin: PluginOverviewItem;
};

/** Extract managed MCP server rows from installed Plugins and standalone Registry MCP items. */
export function buildManagedMcpRows(
  plugins: readonly PluginOverviewItem[]
): ManagedMcpRow[] {
  const rows: ManagedMcpRow[] = [];
  for (const plugin of plugins) {
    const origin: "registry" | "plugin" =
      plugin.record.kind === "mcp-server" ? "registry" : "plugin";
    const ownerName = pluginDisplayName(plugin);
    for (const server of plugin.mcpServers) {
      rows.push({
        serverId: server.serverId,
        serverKey: server.serverKey,
        runtimeName: server.runtimeName,
        transportType: server.transportType,
        exposure: server.exposure,
        ...(server.recommendedExposure === undefined
          ? {}
          : { recommendedExposure: server.recommendedExposure }),
        disabled: server.disabled || !plugin.record.enabled,
        origin,
        isLocalDev: plugin.record.installMode === "local-link",
        ownerName,
        plugin,
      });
    }
  }
  return rows;
}

/** Filter managed MCP rows by origin and free-text query. */
export function filterManagedMcpRows(
  rows: readonly ManagedMcpRow[],
  originFilter: McpOriginFilter,
  searchQuery: string
): ManagedMcpRow[] {
  const needle = searchQuery.trim().toLocaleLowerCase();
  return rows.filter((row) => {
    if (originFilter !== "all" && row.origin !== originFilter) {
      return false;
    }
    if (needle === "") {
      return true;
    }
    return `${row.runtimeName} ${row.serverKey} ${row.ownerName} ${row.plugin.record.canonicalId} ${row.transportType}`
      .toLocaleLowerCase()
      .includes(needle);
  });
}

export function CapabilitiesMcpSection() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchQuery, setSearchQuery] = useState("");
  const [originFilter, setOriginFilter] = useState<McpOriginFilter>("all");
  const [drawerPluginId, setDrawerPluginId] = useState<string | null>(null);
  const [upgradeTarget, setUpgradeTarget] = useState<PluginOverviewItem | null>(
    null
  );
  const [uninstallTarget, setUninstallTarget] =
    useState<PluginOverviewItem | null>(null);
  const [renameTarget, setRenameTarget] = useState<{
    readonly installId: string;
    readonly currentName: string;
  } | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const renameFormId = useId();

  const settingsQuery = useQuery({
    queryKey: ["settings"],
    queryFn: async () => await client.setting.get(),
  });

  const pluginsQuery = useQuery({
    queryKey: ["plugins"],
    queryFn: async () => await client.plugin.list(),
  });

  const diagnosticsQuery = useQuery({
    queryKey: ["plugin-diagnostics-global"],
    queryFn: async () => await client.plugin.diagnosticsGlobal(),
  });

  const statusQuery = useQuery({
    queryKey: ["mcp-status"],
    queryFn: async () => await client.mcp.statuses(),
    refetchInterval: 15_000,
  });

  const assignmentsQuery = useQuery({
    queryKey: ["capability-assignments"],
    queryFn: async () => await client.bot.listCapabilityAssignments(),
  });

  const projectsQuery = useQuery({
    queryKey: ["list_projects"],
    queryFn: async () => await client.project.list(),
  });

  const saveMutation = useMutation({
    mutationFn: async (mcpServers: McpServerRow[]) =>
      await client.setting.update({ mcpServers }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["settings"] });
      void queryClient.invalidateQueries({ queryKey: ["mcp-status"] });
      void queryClient.invalidateQueries({ queryKey: ["bot-mcp-status"] });
    },
  });

  const toggleDirectExposureMutation = useMutation({
    mutationFn: async (input: { serverId: string; direct: boolean }) => {
      const current = new Set(settingsQuery.data?.directExposureMcpIds);
      if (input.direct) {
        current.add(input.serverId);
      } else {
        current.delete(input.serverId);
      }
      return await client.setting.update({
        directExposureMcpIds: [...current].toSorted(),
      });
    },
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const togglePluginMutation = useMutation({
    mutationFn: async (input: { installId: string; enabled: boolean }) =>
      await client.plugin.setEnabled(input),
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const reloadPluginMutation = useMutation({
    mutationFn: async (installId: string) =>
      await client.plugin.reload({ installId }),
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const renameMutation = useMutation({
    mutationFn: async (input: { installId: string; runtimeName: string }) =>
      await client.plugin.setRuntimeName(input),
    onSuccess: async () => {
      setRenameTarget(null);
      await invalidatePluginQueries(queryClient);
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const retryMutation = useMutation({
    mutationFn: async (id: string) => await client.mcp.retry({ id }),
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const rollbackMutation = useMutation({
    mutationFn: async (installId: string) =>
      await client.plugin.rollback({
        installId,
        includeCoordinatedDependencies: true,
      }),
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
      toast({
        description: t("capabilities.plugins.drawer.diagnostics.rollbackDone"),
        type: "success",
      });
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const authorizeMutation = useMutation({
    mutationFn: async (id: string) => await client.mcp.authorize({ id }),
    onSuccess: (result) => {
      if (result.url !== undefined) {
        window.open(result.url, "_blank", "noopener,noreferrer");
      }
      void queryClient.invalidateQueries({ queryKey: ["mcp-status"] });
    },
  });

  const revokeMutation = useMutation({
    mutationFn: async (id: string) => await client.mcp.revoke({ id }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["mcp-status"] });
    },
  });

  const servers = settingsQuery.data?.mcpServers ?? [];
  const plugins = useMemo(
    () => pluginsQuery.data?.items ?? [],
    [pluginsQuery.data?.items]
  );
  const globalDiagnostics = diagnosticsQuery.data?.items ?? [];
  const statuses = statusQuery.data ?? [];
  const bots = assignmentsQuery.data?.bots ?? [];
  const projects = projectsQuery.data?.projects ?? [];
  const allServerIds = servers.map((server) => server.id);

  const managedRows = useMemo(() => buildManagedMcpRows(plugins), [plugins]);
  const visibleManagedRows = useMemo(
    () => filterManagedMcpRows(managedRows, originFilter, searchQuery),
    [managedRows, originFilter, searchQuery]
  );

  const counts: Record<McpOriginFilter, number> = {
    all: servers.length + managedRows.length,
    host: servers.length,
    registry: managedRows.filter((row) => row.origin === "registry").length,
    plugin: managedRows.filter((row) => row.origin === "plugin").length,
  };

  const { busyBotIds: busyHostBotIds, toggle: toggleBot } =
    useCapabilityBotToggle({
      botQueryKey: "bot-mcp-status",
      save: async (serverId, bot, checked) => {
        const { mcp: nextMcp, modeChangedFromAll } = computeNextBotMcpConfig(
          bot.mcp,
          serverId,
          checked,
          allServerIds
        );
        await client.bot.updateGlobalMcp({
          botId: bot.id,
          globalMode: nextMcp.globalMode,
          globalServerIds: nextMcp.globalServerIds,
        });
        return { modeChangedFromAll };
      },
    });

  const { busyBotIds: busyPluginBotIds, toggle: togglePluginBot } =
    useCapabilityBotToggle({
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

  const showHost = originFilter === "all" || originFilter === "host";
  const showManaged = originFilter !== "host";

  const drawerPlugin =
    drawerPluginId === null
      ? null
      : (plugins.find((p) => p.record.installId === drawerPluginId) ?? null);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto flex min-w-0 flex-wrap items-center gap-2">
          <SegmentedControl
            onValueChange={(next) => {
              if (
                next === "all" ||
                next === "host" ||
                next === "registry" ||
                next === "plugin"
              ) {
                setOriginFilter(next);
              }
            }}
            size="sm"
            value={originFilter}
          >
            {(["all", "host", "registry", "plugin"] as const).map((filter) => (
              <SegmentedControlItem key={filter} value={filter}>
                {t(`capabilities.mcp.filters.${filter}`)}
                <span className="text-muted-foreground text-xs tabular-nums">
                  {counts[filter]}
                </span>
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>

        <div className="relative w-48 lg:w-56">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label={t("capabilities.mcp.search")}
            className="h-8 pl-8 text-sm"
            onChange={(event) => {
              setSearchQuery(event.target.value);
            }}
            placeholder={t("capabilities.mcp.search")}
            value={searchQuery}
          />
        </div>
      </div>

      {showHost ? (
        <McpServerManager
          headerStart={
            <div className="flex items-center gap-2">
              <SettingGroupTitle className="text-base">
                {t("capabilities.origin.host")}
              </SettingGroupTitle>
            </div>
          }
          isAuthorizing={authorizeMutation.isPending}
          isRevoking={revokeMutation.isPending}
          isSaving={saveMutation.isPending}
          onAuthorize={async (id) => await authorizeMutation.mutateAsync(id)}
          onRevoke={async (id) => await revokeMutation.mutateAsync(id)}
          onSaveServers={async (nextServers) => {
            await saveMutation.mutateAsync(nextServers);
          }}
          onTestServer={async (server) => await client.mcp.test(server)}
          renderServerExtra={(server) => (
            <BotAssignmentPopover
              bots={bots}
              busyBotIds={busyHostBotIds}
              isAllMode={(bot) => bot.mcp.globalMode === "all"}
              isUsing={(bot) => isBotUsingGlobalMcp(bot.mcp, server.id)}
              label={`${t("capabilities.bots.assignTitle")} ${server.name}`}
              onToggle={(bot, checked) => {
                void toggleBot(server.id, bot, checked);
              }}
            />
          )}
          searchQuery={searchQuery}
          servers={servers}
          statuses={statuses}
          title={t("capabilities.sections.mcp")}
        />
      ) : null}

      {showManaged && (managedRows.length > 0 || !showHost) ? (
        <div className="flex flex-col">
          <SettingGroupHeader className="flex-row items-center justify-between gap-2">
            <SettingGroupTitle className="text-base">
              {originFilter === "registry"
                ? t("capabilities.origin.registry")
                : originFilter === "plugin"
                  ? t("capabilities.origin.plugin")
                  : `${t("capabilities.origin.registry")} / ${t("capabilities.origin.plugin")}`}
            </SettingGroupTitle>
          </SettingGroupHeader>

          <SettingGroup>
            {visibleManagedRows.length === 0 ? (
              <div className="flex h-20 items-center justify-center text-muted-foreground text-sm">
                {managedRows.length === 0
                  ? t("settings.mcp.empty")
                  : t("capabilities.noMatches")}
              </div>
            ) : (
              visibleManagedRows.map((row, index) => {
                const status = statuses.find((s) => s.id === row.serverId);
                const statusKey: McpServerStatus = status?.status ?? "idle";
                const isDirect = row.exposure === "direct";

                return (
                  <Fragment key={row.serverId}>
                    {index > 0 ? <SettingSeparator /> : null}
                    <SettingItem variant="muted">
                      <SettingItemContent>
                        <SettingItemTitle className="flex flex-wrap items-center gap-2">
                          <span
                            className={cn(
                              "size-2 shrink-0 rounded-full",
                              STATUS_DOT[statusKey] ?? STATUS_DOT.idle
                            )}
                          />
                          <span className="font-medium font-mono">
                            {row.runtimeName}
                          </span>
                          <CapabilityOriginBadge
                            isLocalDev={row.isLocalDev}
                            origin={row.origin}
                          />
                          <Badge className="font-normal" variant="secondary">
                            {row.transportType}
                          </Badge>
                          {row.recommendedExposure === "direct" && !isDirect ? (
                            <Badge
                              className="border-info/30 bg-info/10 font-normal text-info"
                              variant="outline"
                            >
                              {t("capabilities.mcp.exposure.recommendedDirect")}
                            </Badge>
                          ) : null}
                          {row.origin === "plugin" ? (
                            <Badge className="font-normal" variant="outline">
                              {t("capabilities.mcp.fromPlugin", {
                                plugin: row.ownerName,
                              })}
                            </Badge>
                          ) : null}
                        </SettingItemTitle>
                        <div className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
                          <span>{t(STATUS_LABEL_KEY[statusKey])}</span>
                          {status?.toolCount ? (
                            <span>
                              ·{" "}
                              {t("settings.mcp.toolCount", {
                                count: status.toolCount,
                              })}
                            </span>
                          ) : null}
                          {status?.error ? (
                            <span className="truncate text-destructive">
                              · {status.error}
                            </span>
                          ) : null}
                        </div>
                      </SettingItemContent>

                      <SettingItemActions className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {statusKey === "needs-auth" ? (
                          <Button
                            disabled={authorizeMutation.isPending}
                            onClick={() => {
                              authorizeMutation.mutate(row.serverId);
                            }}
                            size="sm"
                            type="button"
                            variant="outline"
                          >
                            <KeyRound aria-hidden className="size-3.5" />
                            {t("settings.mcp.authorize")}
                          </Button>
                        ) : status?.authorized ? (
                          <Button
                            disabled={revokeMutation.isPending}
                            onClick={() => {
                              revokeMutation.mutate(row.serverId);
                            }}
                            size="sm"
                            type="button"
                            variant="ghost"
                          >
                            <LogOut aria-hidden className="size-3.5" />
                            {t("settings.mcp.revoke")}
                          </Button>
                        ) : null}

                        {statusKey === "circuit-open" ||
                        statusKey === "failed" ||
                        statusKey === "degraded" ? (
                          <>
                            <Button
                              disabled={retryMutation.isPending}
                              onClick={() => {
                                retryMutation.mutate(row.serverId);
                              }}
                              size="sm"
                              type="button"
                              variant="outline"
                            >
                              <RefreshCwIcon aria-hidden className="size-3.5" />
                              {t("capabilities.mcp.retry")}
                            </Button>
                            {row.plugin.record.installMode === "managed-copy" &&
                            row.plugin.record.previousRevision !== null ? (
                              <Button
                                disabled={rollbackMutation.isPending}
                                onClick={() => {
                                  rollbackMutation.mutate(
                                    row.plugin.record.installId
                                  );
                                }}
                                size="sm"
                                type="button"
                                variant="outline"
                              >
                                <RotateCcwIcon
                                  aria-hidden
                                  className="size-3.5"
                                />
                                {t("capabilities.plugins.actions.rollback")}
                              </Button>
                            ) : null}
                          </>
                        ) : null}

                        <label className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1 text-xs">
                          <span className="text-muted-foreground">
                            {t("capabilities.mcp.exposure.toggleDirect")}
                          </span>
                          <Switch
                            aria-label={t(
                              "capabilities.mcp.exposure.toggleDirectLabel",
                              { name: row.runtimeName }
                            )}
                            checked={isDirect}
                            disabled={toggleDirectExposureMutation.isPending}
                            onCheckedChange={(direct) => {
                              toggleDirectExposureMutation.mutate({
                                serverId: row.serverId,
                                direct,
                              });
                            }}
                            size="sm"
                          />
                        </label>

                        {row.origin === "plugin" ? (
                          <Button
                            onClick={() => {
                              void navigate({
                                to: "/capabilities/plugins",
                                search: {
                                  plugin: row.plugin.record.installId,
                                  tab: "components",
                                },
                              });
                            }}
                            size="sm"
                            type="button"
                            variant="outline"
                          >
                            <ExternalLinkIcon
                              aria-hidden
                              className="size-3.5"
                            />
                            {t("capabilities.mcp.openPlugin")}
                          </Button>
                        ) : (
                          <>
                            <Button
                              onClick={() => {
                                setRenameTarget({
                                  installId: row.plugin.record.installId,
                                  currentName: row.runtimeName,
                                });
                                setRenameDraft(row.runtimeName);
                              }}
                              size="sm"
                              type="button"
                              variant="ghost"
                            >
                              <PencilIcon aria-hidden className="size-3.5" />
                              {t("capabilities.mcp.renameRuntimeName")}
                            </Button>
                            {row.plugin.record.installMode ===
                            "managed-copy" ? (
                              <Button
                                onClick={() => {
                                  setUpgradeTarget(row.plugin);
                                }}
                                size="sm"
                                type="button"
                                variant="outline"
                              >
                                <ArrowUpRightIcon
                                  aria-hidden
                                  className="size-3.5"
                                />
                                {t("capabilities.plugins.actions.upgrade")}
                              </Button>
                            ) : null}
                            <Button
                              onClick={() => {
                                setDrawerPluginId(row.plugin.record.installId);
                              }}
                              size="sm"
                              type="button"
                              variant="ghost"
                            >
                              <Settings2Icon aria-hidden className="size-3.5" />
                              {t("capabilities.plugins.actions.configure")}
                            </Button>
                            <Button
                              aria-label={`${t("capabilities.plugins.actions.uninstall")} ${row.runtimeName}`}
                              onClick={() => {
                                setUninstallTarget(row.plugin);
                              }}
                              size="icon-sm"
                              type="button"
                              variant="ghost"
                            >
                              <Trash2Icon className="size-3.5" />
                            </Button>
                            <BotAssignmentPopover
                              bots={bots}
                              busyBotIds={busyPluginBotIds}
                              isAllMode={(bot) => bot.plugins?.mode === "all"}
                              isUsing={(bot) =>
                                isBotUsingPlugin(
                                  bot.plugins,
                                  row.plugin.record.installId,
                                  row.plugin.record.defaultForAllBots,
                                  row.plugin.record.installedBy
                                )
                              }
                              label={`${t("capabilities.bots.assignTitle")} ${row.runtimeName}`}
                              onToggle={(bot, checked) => {
                                void togglePluginBot(
                                  row.plugin.record.installId,
                                  bot,
                                  checked
                                );
                              }}
                            />
                            <Switch
                              aria-label={t(
                                "capabilities.plugins.enableLabel",
                                {
                                  name: row.runtimeName,
                                }
                              )}
                              checked={row.plugin.record.enabled}
                              disabled={togglePluginMutation.isPending}
                              onCheckedChange={(enabled) => {
                                togglePluginMutation.mutate({
                                  installId: row.plugin.record.installId,
                                  enabled,
                                });
                              }}
                            />
                          </>
                        )}
                      </SettingItemActions>
                    </SettingItem>
                  </Fragment>
                );
              })
            )}
          </SettingGroup>
        </div>
      ) : null}

      <Dialog
        onOpenChange={(open) => {
          if (!open) {
            setRenameTarget(null);
          }
        }}
        open={renameTarget !== null}
      >
        <DialogContent size="default">
          <DialogHeader>
            <DialogTitle>{t("capabilities.mcp.renameTitle")}</DialogTitle>
          </DialogHeader>
          <form
            id={renameFormId}
            onSubmit={(event) => {
              event.preventDefault();
              if (!renameTarget || !renameDraft.trim()) {
                return;
              }
              renameMutation.mutate({
                installId: renameTarget.installId,
                runtimeName: renameDraft.trim(),
              });
            }}
          >
            <Input
              autoCapitalize="none"
              autoComplete="off"
              className="font-mono text-xs"
              onChange={(event) => {
                setRenameDraft(event.target.value);
              }}
              placeholder={t("capabilities.mcp.renamePlaceholder")}
              spellCheck={false}
              value={renameDraft}
            />
          </form>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>
              {t("bots.actions.cancel")}
            </DialogClose>
            <Button
              disabled={!renameDraft.trim() || renameMutation.isPending}
              form={renameFormId}
              loading={renameMutation.isPending}
              type="submit"
            >
              {t("capabilities.mcp.renameSave")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <PluginDrawer
        bots={bots}
        globalDiagnostics={globalDiagnostics}
        isMutating={
          togglePluginMutation.isPending || reloadPluginMutation.isPending
        }
        onOpenChange={(open) => {
          if (!open) {
            setDrawerPluginId(null);
          }
        }}
        onReload={(installId) => {
          reloadPluginMutation.mutate(installId);
        }}
        onRequestUninstall={setUninstallTarget}
        onRequestUpgrade={setUpgradeTarget}
        onToggleEnabled={(installId, enabled) => {
          togglePluginMutation.mutate({ installId, enabled });
        }}
        open={drawerPlugin !== null}
        plugin={drawerPlugin}
        projects={projects}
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
    </div>
  );
}
