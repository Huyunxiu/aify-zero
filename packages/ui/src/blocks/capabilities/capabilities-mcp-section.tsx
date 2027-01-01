import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { mcpAuthType } from "@workspace/agent-client";
import type { McpServerStatus } from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { Input } from "@workspace/ui/components/input";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { Switch } from "@workspace/ui/components/switch";
import { toast } from "@workspace/ui/components/toast";
import {
  ArrowUpRightIcon,
  ChevronDown,
  ExternalLinkIcon,
  KeyRound,
  LayoutGridIcon,
  ListIcon,
  LogOut,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  Settings2Icon,
  Trash2Icon,
} from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/transport/orpc";
import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  McpServerDeleteDialog,
  McpServerDialog,
} from "../mcp/mcp-server-dialog";
import {
  STATUS_DOT,
  STATUS_LABEL_KEY,
  filterMcpServers,
} from "../mcp/mcp-server-manager";
import type { McpServerRow } from "../mcp/mcp-server-manager";
import { SettingGroup } from "../settings/setting-frame";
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
import { McpOverviewCards, McpOverviewList } from "./mcp-overview-views";
import type { McpOverviewItem, McpOverviewLayout } from "./mcp-overview-views";
import {
  invalidatePluginQueries,
  pluginDisplayName,
} from "./plugins/plugin-queries";
import type { PluginOverviewItem } from "./plugins/plugin-queries";
import { PluginStoreButton } from "./plugins/plugin-store-button";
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
  const [layout, setLayout] = useState<McpOverviewLayout>("list");
  const [hostDialog, setHostDialog] = useState<
    | { readonly mode: "create" }
    | { readonly mode: "edit"; readonly server: McpServerRow }
    | null
  >(null);
  const [deleteHostTarget, setDeleteHostTarget] = useState<McpServerRow | null>(
    null
  );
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

  const statusQuery = useQuery({
    queryKey: ["mcp-status"],
    queryFn: async () => await client.mcp.statuses(),
    refetchInterval: 15_000,
  });

  const assignmentsQuery = useQuery({
    queryKey: ["capability-assignments"],
    queryFn: async () => await client.bot.listCapabilityAssignments(),
  });

  const saveMutation = useMutation({
    mutationFn: async (mcpServers: McpServerRow[]) =>
      await client.setting.update({ mcpServers }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["settings"] });
      void queryClient.invalidateQueries({ queryKey: ["mcp-status"] });
      void queryClient.invalidateQueries({ queryKey: ["bot-mcp-status"] });
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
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
  const statuses = statusQuery.data ?? [];
  const bots = assignmentsQuery.data?.bots ?? [];
  const allServerIds = servers.map((server) => server.id);

  const managedRows = useMemo(() => buildManagedMcpRows(plugins), [plugins]);
  const visibleManagedRows = useMemo(
    () => filterManagedMcpRows(managedRows, originFilter, searchQuery),
    [managedRows, originFilter, searchQuery]
  );
  const visibleHosts =
    originFilter === "all" || originFilter === "host"
      ? filterMcpServers(servers, searchQuery)
      : [];

  const counts: Record<McpOriginFilter, number> = {
    all: servers.length + managedRows.length,
    host: servers.length,
    registry: managedRows.filter((row) => row.origin === "registry").length,
    plugin: managedRows.filter((row) => row.origin === "plugin").length,
  };

  const statusOf = (id: string) => statuses.find((row) => row.id === id);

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

  const removeHost = async (serverId: string) => {
    try {
      await saveMutation.mutateAsync(
        servers.filter((server) => server.id !== serverId)
      );
      setDeleteHostTarget(null);
    } catch {
      // The save mutation shows the error toast.
    }
  };

  const renderDirectExposure = (row: ManagedMcpRow, compact: boolean) => (
    <label
      className={
        compact
          ? "inline-flex items-center gap-1.5"
          : "inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1 text-xs"
      }
      title={compact ? t("capabilities.mcp.exposure.toggleDirect") : undefined}
    >
      <span
        className={
          compact ? "text-muted-foreground text-xs" : "text-muted-foreground"
        }
      >
        {t("capabilities.mcp.exposure.toggleDirect")}
      </span>
      <Switch
        aria-label={t("capabilities.mcp.exposure.toggleDirectLabel", {
          name: row.runtimeName,
        })}
        checked={row.exposure === "direct"}
        disabled={toggleDirectExposureMutation.isPending}
        onCheckedChange={(direct) => {
          toggleDirectExposureMutation.mutate({
            serverId: row.serverId,
            direct,
          });
        }}
      />
    </label>
  );

  const renderHostAuthentication = (server: McpServerRow, compact: boolean) => {
    if (mcpAuthType(server) !== "oauth") {
      return null;
    }

    const status = statusOf(server.id);
    const label: McpServerStatus = status?.status ?? "idle";
    const authLabel = t("settings.mcp.authMenu");

    return (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={compact ? authLabel : undefined}
              className={
                compact ? undefined : "h-7 gap-1 px-2 text-muted-foreground"
              }
              size={compact ? "icon-sm" : "sm"}
              title={compact ? authLabel : undefined}
              type="button"
              variant="ghost"
            />
          }
        >
          {compact ? (
            <KeyRound aria-hidden className="size-3.5" />
          ) : (
            <>
              {authLabel}
              <ChevronDown aria-hidden className="size-3.5" />
            </>
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-auto min-w-44">
          <DropdownMenuItem
            disabled={authorizeMutation.isPending}
            onClick={() => {
              authorizeMutation.mutate(server.id);
            }}
          >
            <KeyRound />
            {label === "needs-auth" || !status?.authorized
              ? t("settings.mcp.authorize")
              : t("settings.mcp.reauthorize")}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!status?.authorized || revokeMutation.isPending}
            onClick={() => {
              revokeMutation.mutate(server.id);
            }}
          >
            <LogOut />
            {t("settings.mcp.revoke")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };

  const renderHostActions = (server: McpServerRow, compact: boolean) => {
    const editLabel = `${t("edit")} ${server.name}`;
    const deleteLabel = `${t("settings.mcp.delete")} ${server.name}`;

    return (
      <>
        {renderHostAuthentication(server, compact)}
        <Button
          aria-label={editLabel}
          disabled={saveMutation.isPending}
          onClick={() => {
            setHostDialog({ mode: "edit", server });
          }}
          size="icon-sm"
          title={compact ? editLabel : undefined}
          type="button"
          variant="ghost"
        >
          <PencilIcon aria-hidden className="size-3.5" />
        </Button>
        <Button
          aria-label={deleteLabel}
          disabled={saveMutation.isPending}
          onClick={() => {
            setDeleteHostTarget(server);
          }}
          size="icon-sm"
          title={compact ? deleteLabel : undefined}
          type="button"
          variant="ghost"
        >
          <Trash2Icon aria-hidden className="size-3.5" />
        </Button>
        <Switch
          aria-label={`${t("settings.mcp.enabled")} ${server.name}`}
          checked={server.enabled ?? true}
          disabled={saveMutation.isPending}
          onCheckedChange={(enabled) => {
            saveMutation.mutate(
              servers.map((row) =>
                row.id === server.id ? { ...row, enabled } : row
              )
            );
          }}
        />
      </>
    );
  };

  const renderManagedActions = (
    row: ManagedMcpRow,
    compact: boolean,
    includeDirectExposure: boolean
  ) => {
    const status = statusOf(row.serverId);
    const statusKey: McpServerStatus = status?.status ?? "idle";
    const retryAllowed =
      statusKey === "circuit-open" ||
      statusKey === "failed" ||
      statusKey === "degraded";
    const authorizeLabel = `${t("settings.mcp.authorize")} ${row.runtimeName}`;
    const revokeLabel = `${t("settings.mcp.revoke")} ${row.runtimeName}`;
    const retryLabel = `${t("capabilities.mcp.retry")} ${row.runtimeName}`;
    const rollbackLabel = `${t("capabilities.plugins.actions.rollback")} ${row.runtimeName}`;
    const openLabel = `${t("capabilities.mcp.openPlugin")} ${row.runtimeName}`;
    const renameLabel = `${t("capabilities.mcp.renameRuntimeName")} ${row.runtimeName}`;
    const upgradeLabel = `${t("capabilities.plugins.actions.upgrade")} ${row.runtimeName}`;
    const configureLabel = `${t("capabilities.plugins.actions.configure")} ${row.runtimeName}`;
    const uninstallLabel = `${t("capabilities.plugins.actions.uninstall")} ${row.runtimeName}`;

    return (
      <>
        {statusKey === "needs-auth" ? (
          <Button
            aria-label={compact ? authorizeLabel : undefined}
            disabled={authorizeMutation.isPending}
            onClick={() => {
              authorizeMutation.mutate(row.serverId);
            }}
            size={compact ? "icon-sm" : "sm"}
            title={compact ? authorizeLabel : undefined}
            type="button"
            variant={compact ? "ghost" : "outline"}
          >
            <KeyRound aria-hidden className="size-3.5" />
            {compact ? null : t("settings.mcp.authorize")}
          </Button>
        ) : status?.authorized ? (
          <Button
            aria-label={compact ? revokeLabel : undefined}
            disabled={revokeMutation.isPending}
            onClick={() => {
              revokeMutation.mutate(row.serverId);
            }}
            size={compact ? "icon-sm" : "sm"}
            title={compact ? revokeLabel : undefined}
            type="button"
            variant="ghost"
          >
            <LogOut aria-hidden className="size-3.5" />
            {compact ? null : t("settings.mcp.revoke")}
          </Button>
        ) : null}

        {retryAllowed ? (
          <>
            <Button
              aria-label={compact ? retryLabel : undefined}
              disabled={retryMutation.isPending}
              onClick={() => {
                retryMutation.mutate(row.serverId);
              }}
              size={compact ? "icon-sm" : "sm"}
              title={compact ? retryLabel : undefined}
              type="button"
              variant={compact ? "ghost" : "outline"}
            >
              <RefreshCwIcon aria-hidden className="size-3.5" />
              {compact ? null : t("capabilities.mcp.retry")}
            </Button>
            {row.plugin.record.installMode === "managed-copy" &&
            row.plugin.record.previousRevision !== null ? (
              <Button
                aria-label={compact ? rollbackLabel : undefined}
                disabled={rollbackMutation.isPending}
                onClick={() => {
                  rollbackMutation.mutate(row.plugin.record.installId);
                }}
                size={compact ? "icon-sm" : "sm"}
                title={compact ? rollbackLabel : undefined}
                type="button"
                variant={compact ? "ghost" : "outline"}
              >
                <RotateCcwIcon aria-hidden className="size-3.5" />
                {compact ? null : t("capabilities.plugins.actions.rollback")}
              </Button>
            ) : null}
          </>
        ) : null}

        {includeDirectExposure ? renderDirectExposure(row, compact) : null}

        {row.origin === "plugin" ? (
          <Button
            aria-label={compact ? openLabel : undefined}
            onClick={() => {
              void navigate({
                params: {
                  installId: row.plugin.record.installId,
                },
                search: { tab: "components" },
                to: "/capabilities/plugins/$installId",
              });
            }}
            size={compact ? "icon-sm" : "sm"}
            title={compact ? openLabel : undefined}
            type="button"
            variant={compact ? "ghost" : "outline"}
          >
            <ExternalLinkIcon aria-hidden className="size-3.5" />
            {compact ? null : t("capabilities.mcp.openPlugin")}
          </Button>
        ) : (
          <>
            <Button
              aria-label={compact ? renameLabel : undefined}
              onClick={() => {
                setRenameTarget({
                  installId: row.plugin.record.installId,
                  currentName: row.runtimeName,
                });
                setRenameDraft(row.runtimeName);
              }}
              size={compact ? "icon-sm" : "sm"}
              title={compact ? renameLabel : undefined}
              type="button"
              variant="ghost"
            >
              <PencilIcon aria-hidden className="size-3.5" />
              {compact ? null : t("capabilities.mcp.renameRuntimeName")}
            </Button>
            {row.plugin.record.installMode === "managed-copy" ? (
              <Button
                aria-label={compact ? upgradeLabel : undefined}
                onClick={() => {
                  setUpgradeTarget(row.plugin);
                }}
                size={compact ? "icon-sm" : "sm"}
                title={compact ? upgradeLabel : undefined}
                type="button"
                variant={compact ? "ghost" : "outline"}
              >
                <ArrowUpRightIcon aria-hidden className="size-3.5" />
                {compact ? null : t("capabilities.plugins.actions.upgrade")}
              </Button>
            ) : null}
            <Button
              aria-label={compact ? configureLabel : undefined}
              onClick={() => {
                void navigate({
                  params: {
                    installId: row.plugin.record.installId,
                  },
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
              {compact ? null : t("capabilities.plugins.actions.configure")}
            </Button>
            <Button
              aria-label={uninstallLabel}
              onClick={() => {
                setUninstallTarget(row.plugin);
              }}
              size="icon-sm"
              title={compact ? uninstallLabel : undefined}
              type="button"
              variant="ghost"
            >
              <Trash2Icon aria-hidden className="size-3.5" />
            </Button>
          </>
        )}

        <Switch
          aria-label={t("capabilities.plugins.enableLabel", {
            name: row.runtimeName,
          })}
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
    );
  };

  const hostItems: McpOverviewItem[] = visibleHosts.map((server) => {
    const status = statusOf(server.id);
    const statusKey: McpServerStatus = status?.status ?? "idle";

    return {
      key: server.id,
      name: server.name,
      enabled: server.enabled ?? true,
      origin: "host",
      transportType: server.transport.type,
      statusLabel: t(STATUS_LABEL_KEY[statusKey]),
      statusDot: STATUS_DOT[statusKey] ?? STATUS_DOT.idle,
      ...(status?.toolCount ? { toolCount: status.toolCount } : {}),
      ...(status?.error ? { error: status.error } : {}),
      onOpen: () => {
        setHostDialog({ mode: "edit", server });
      },
      botAssignment: (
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
      ),
      cardActions: renderHostActions(server, true),
      listActions: renderHostActions(server, false),
    };
  });

  const managedItems: McpOverviewItem[] = visibleManagedRows.map((row) => {
    const status = statusOf(row.serverId);
    const statusKey: McpServerStatus = status?.status ?? "idle";
    const isDirect = row.exposure === "direct";

    return {
      key: row.serverId,
      name: row.runtimeName,
      enabled: row.plugin.record.enabled,
      origin: row.origin,
      transportType: row.transportType,
      isLocalDev: row.isLocalDev,
      recommendedDirect: row.recommendedExposure === "direct" && !isDirect,
      ...(row.origin === "plugin" ? { ownerName: row.ownerName } : {}),
      statusLabel: t(STATUS_LABEL_KEY[statusKey]),
      statusDot: STATUS_DOT[statusKey] ?? STATUS_DOT.idle,
      ...(status?.toolCount ? { toolCount: status.toolCount } : {}),
      ...(status?.error ? { error: status.error } : {}),
      onOpen: () => {
        void navigate({
          params: {
            installId: row.plugin.record.installId,
          },
          search: {
            tab: row.origin === "registry" ? "config" : "components",
          },
          to: "/capabilities/plugins/$installId",
        });
      },
      cardExtra: renderDirectExposure(row, true),
      botAssignment: (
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
            void togglePluginBot(row.plugin.record.installId, bot, checked);
          }}
        />
      ),
      cardActions: renderManagedActions(row, true, false),
      listActions: renderManagedActions(row, false, true),
    };
  });

  const visibleItems = [...hostItems, ...managedItems];
  const isLoading = settingsQuery.isLoading || pluginsQuery.isLoading;
  const totalItemCount = servers.length + managedRows.length;

  return (
    <div className="flex flex-col gap-4">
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

        <Button
          onClick={() => {
            setHostDialog({ mode: "create" });
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          <PlusIcon aria-hidden className="size-3.5" />
          {t("settings.mcp.addServer")}
        </Button>

        <PluginStoreButton initialKind="mcp-server" />

        <SegmentedControl
          onValueChange={(next) => {
            if (next === "cards" || next === "list") {
              setLayout(next);
            }
          }}
          value={layout}
        >
          <SegmentedControlItem
            aria-label={t("capabilities.mcp.views.cards")}
            className="h-7 sm:h-7"
            title={t("capabilities.mcp.views.cards")}
            value="cards"
          >
            <LayoutGridIcon aria-hidden className="size-4" />
          </SegmentedControlItem>
          <SegmentedControlItem
            aria-label={t("capabilities.mcp.views.list")}
            className="h-7 sm:h-7"
            title={t("capabilities.mcp.views.list")}
            value="list"
          >
            <ListIcon aria-hidden className="size-4" />
          </SegmentedControlItem>
        </SegmentedControl>
      </div>

      {isLoading ? (
        <SettingGroup>
          <div className="flex h-20 items-center justify-center text-muted-foreground text-sm">
            {t("capabilities.loading")}
          </div>
        </SettingGroup>
      ) : visibleItems.length === 0 ? (
        <SettingGroup>
          <div className="flex h-20 items-center justify-center text-muted-foreground text-sm">
            {totalItemCount === 0
              ? t("settings.mcp.empty")
              : t("capabilities.noMatches")}
          </div>
        </SettingGroup>
      ) : layout === "cards" ? (
        <McpOverviewCards items={visibleItems} />
      ) : (
        <McpOverviewList items={visibleItems} />
      )}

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
          <DialogFooter showDivider>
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

      {hostDialog ? (
        <McpServerDialog
          editingServer={hostDialog.mode === "edit" ? hostDialog.server : null}
          key={hostDialog.mode === "edit" ? hostDialog.server.id : "create"}
          onOpenChange={(open) => {
            if (!open) {
              setHostDialog(null);
            }
          }}
          onSaveServers={async (next) => {
            await saveMutation.mutateAsync(next);
          }}
          onTestServer={async (server) => await client.mcp.test(server)}
          open
          servers={servers}
        />
      ) : null}

      <McpServerDeleteDialog
        isSaving={saveMutation.isPending}
        onConfirm={() => {
          if (deleteHostTarget !== null) {
            void removeHost(deleteHostTarget.id);
          }
        }}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteHostTarget(null);
          }
        }}
        open={deleteHostTarget !== null}
        serverName={deleteHostTarget?.name}
      />
    </div>
  );
}
