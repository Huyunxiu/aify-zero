import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { SkillDiagnostic } from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import type { PluginDiagnosticItem } from "@workspace/shared/plugin";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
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
  FolderOpenIcon,
  RefreshCwIcon,
  SearchIcon,
  Settings2Icon,
  Trash2Icon,
  TriangleAlertIcon,
} from "@workspace/ui/icons";
import { openLocalPath } from "@workspace/ui/lib/desktop";
import { client } from "@workspace/ui/lib/orpc";
import { Fragment, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  SettingGroup,
  SettingItem,
  SettingItemActions,
  SettingSeparator,
} from "../settings/setting-frame";
import {
  computeNextBotPluginsConfig,
  computeNextBotSkillsConfig,
  isBotUsingGlobalSkill,
  isBotUsingPlugin,
} from "./bot-assignment";
import type { CapabilityAssignmentBot } from "./bot-assignment";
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
import {
  SkillDetailDialog,
  SkillDiagnosticsBanner,
} from "./skill-detail-dialog";
import type { CapabilitySkillRow } from "./skill-detail-dialog";

export type SkillSourceFilter =
  | "all"
  | "builtin"
  | "host"
  | "registry"
  | "plugin";

export type GlobalSkillRootRow = {
  readonly dir: string;
  readonly path: string;
  readonly exists: boolean;
};

export type CapabilitiesSkillsViewProps = {
  readonly skills: readonly CapabilitySkillRow[];
  readonly roots: readonly GlobalSkillRootRow[];
  readonly diagnostics: readonly SkillDiagnostic[];
  readonly bots: readonly CapabilityAssignmentBot[];
  readonly searchQuery: string;
  readonly sourceFilter: SkillSourceFilter;
  readonly isLoading?: boolean;
  readonly isFetching?: boolean;
  readonly isToggling?: boolean;
  readonly busyBotIds?: ReadonlySet<string>;
  readonly selectedSkillKey?: string | null;
  readonly onSearchChange: (value: string) => void;
  readonly onSourceFilterChange: (value: SkillSourceFilter) => void;
  readonly onRefresh: () => void;
  readonly onOpenRoot: (root: GlobalSkillRootRow) => void;
  readonly onSelectSkillKey: (key: string | null) => void;
  readonly onToggleEnabled: (name: string, enabled: boolean) => void;
  readonly onToggleBot: (
    skillName: string,
    bot: CapabilityAssignmentBot,
    checked: boolean
  ) => void;
  readonly onToggleManagedPluginEnabled?: (
    installId: string,
    enabled: boolean
  ) => void;
  readonly onToggleManagedPluginBot?: (
    installId: string,
    bot: CapabilityAssignmentBot,
    checked: boolean
  ) => void;
  readonly onManageRegistrySkill?: (plugin: PluginOverviewItem) => void;
  readonly onUpgradeRegistrySkill?: (plugin: PluginOverviewItem) => void;
  readonly onUninstallRegistrySkill?: (plugin: PluginOverviewItem) => void;
  readonly onOpenOwningPlugin?: (installId: string) => void;
};

function skillRowKey(skill: CapabilitySkillRow): string {
  if (skill.origin.kind === "registry" || skill.origin.kind === "plugin") {
    return `${skill.origin.kind}:${skill.origin.installId}:${skill.name}`;
  }
  return `${skill.origin.kind}:${skill.name}`;
}

/** Filter skills by four-value origin and free-text query against name, description, and origin metadata. */
export function filterCapabilitySkills(
  skills: readonly CapabilitySkillRow[],
  sourceFilter: SkillSourceFilter,
  searchQuery: string
): CapabilitySkillRow[] {
  const needle = searchQuery.trim().toLocaleLowerCase();
  return skills.filter((skill) => {
    if (sourceFilter !== "all" && skill.origin.kind !== sourceFilter) {
      return false;
    }
    if (needle === "") {
      return true;
    }
    const originText =
      skill.origin.kind === "host"
        ? skill.origin.dir
        : skill.origin.kind === "plugin"
          ? `${skill.origin.pluginName} ${skill.origin.canonicalId}`
          : skill.origin.kind === "registry"
            ? skill.origin.canonicalId
            : "builtin";
    return `${skill.name} ${skill.description} ${originText}`
      .toLocaleLowerCase()
      .includes(needle);
  });
}

/** Merge host/built-in skills with installed standalone `registry` and `plugin` skill contributions. */
export function buildUnifiedCapabilitySkills(
  hostAndBuiltin: readonly CapabilitySkillRow[],
  plugins: readonly PluginOverviewItem[],
  globalDiagnostics: readonly PluginDiagnosticItem[]
): CapabilitySkillRow[] {
  const managedRows: CapabilitySkillRow[] = [];

  for (const plugin of plugins) {
    const isStandaloneSkill = plugin.record.kind === "skill";
    const ownerName = pluginDisplayName(plugin);
    for (const skill of plugin.skills) {
      const matchingDiag = globalDiagnostics.find(
        (diag) =>
          diag.componentType === "skill" &&
          (diag.installId === plugin.record.installId ||
            diag.canonicalId === plugin.record.canonicalId) &&
          (diag.componentKey === skill.componentKey ||
            diag.details?.skillName === skill.name)
      );
      const disambiguatedName =
        matchingDiag?.code === "disambiguated" &&
        typeof matchingDiag.details?.resolvedName === "string"
          ? matchingDiag.details.resolvedName
          : undefined;
      const shadowedBy =
        matchingDiag?.code === "shadowed" &&
        typeof matchingDiag.details?.winnerOrigin === "string"
          ? matchingDiag.details.winnerOrigin
          : undefined;

      managedRows.push({
        name: skill.name,
        description: skill.description,
        content: "",
        location: skill.location,
        dirPath: skill.location,
        origin: isStandaloneSkill
          ? {
              kind: "registry",
              canonicalId: plugin.record.canonicalId,
              installId: plugin.record.installId,
              localDev: plugin.record.installMode === "local-link",
            }
          : {
              kind: "plugin",
              canonicalId: plugin.record.canonicalId,
              installId: plugin.record.installId,
              pluginName: ownerName,
              localDev: plugin.record.installMode === "local-link",
            },
        enabled: plugin.record.enabled && !skill.disabled,
        toggleable: isStandaloneSkill,
        managedPlugin: plugin,
        ...(disambiguatedName === undefined ? {} : { disambiguatedName }),
        ...(shadowedBy === undefined ? {} : { shadowedBy }),
      });
    }
  }

  return [...hostAndBuiltin, ...managedRows];
}

export function CapabilitiesSkillsView({
  skills,
  roots,
  diagnostics,
  bots,
  searchQuery,
  sourceFilter,
  isLoading = false,
  isFetching = false,
  isToggling = false,
  busyBotIds,
  selectedSkillKey = null,
  onSearchChange,
  onSourceFilterChange,
  onRefresh,
  onOpenRoot,
  onSelectSkillKey,
  onToggleEnabled,
  onToggleBot,
  onToggleManagedPluginEnabled,
  onToggleManagedPluginBot,
  onManageRegistrySkill,
  onUpgradeRegistrySkill,
  onUninstallRegistrySkill,
  onOpenOwningPlugin,
}: CapabilitiesSkillsViewProps) {
  const { t } = useTranslation();

  const visibleSkills = filterCapabilitySkills(
    skills,
    sourceFilter,
    searchQuery
  );
  const counts: Record<SkillSourceFilter, number> = {
    all: skills.length,
    builtin: skills.filter((s) => s.origin.kind === "builtin").length,
    host: skills.filter((s) => s.origin.kind === "host").length,
    registry: skills.filter((s) => s.origin.kind === "registry").length,
    plugin: skills.filter((s) => s.origin.kind === "plugin").length,
  };
  const selectedSkill =
    selectedSkillKey === null
      ? null
      : (skills.find((skill) => skillRowKey(skill) === selectedSkillKey) ??
        null);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto flex min-w-0 flex-wrap items-center gap-2">
          <SegmentedControl
            onValueChange={(next) => {
              if (next !== null) {
                onSourceFilterChange(next);
              }
            }}
            size="sm"
            value={sourceFilter}
          >
            {(["all", "builtin", "host", "registry", "plugin"] as const).map(
              (filter) => (
                <SegmentedControlItem key={filter} value={filter}>
                  {t(`capabilities.skills.filters.${filter}`)}
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {counts[filter]}
                  </span>
                </SegmentedControlItem>
              )
            )}
          </SegmentedControl>
        </div>

        <div className="relative w-48 lg:w-56">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label={t("capabilities.skills.search")}
            className="h-8 pl-8 text-sm"
            onChange={(event) => {
              onSearchChange(event.target.value);
            }}
            placeholder={t("capabilities.skills.search")}
            value={searchQuery}
          />
        </div>

        <Button
          loading={isFetching}
          onClick={onRefresh}
          size="sm"
          type="button"
          variant="outline"
        >
          <RefreshCwIcon />
          {t("bots.skills.refresh")}
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button size="sm" type="button" variant="outline" />}
          >
            <FolderOpenIcon />
            {t("capabilities.skills.openFolder")}
            <ChevronDown />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72">
            {roots.map((root) => (
              <DropdownMenuItem
                className="flex flex-col items-start gap-0.5"
                key={root.dir}
                onClick={() => {
                  onOpenRoot(root);
                }}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="font-medium text-sm">{root.dir}</span>
                  {root.exists ? null : (
                    <Badge className="font-normal" variant="outline">
                      {t("capabilities.skills.folderMissing")}
                    </Badge>
                  )}
                </div>
                <span className="w-full truncate font-mono text-muted-foreground text-xs">
                  {root.path}
                </span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <SkillDiagnosticsBanner diagnostics={diagnostics} rounded="lg" />

      <SettingGroup>
        {isLoading ? (
          <div className="flex h-20 items-center justify-center text-muted-foreground text-sm">
            {t("capabilities.loading")}
          </div>
        ) : visibleSkills.length === 0 ? (
          <div className="flex h-20 items-center justify-center text-muted-foreground text-sm">
            {skills.length === 0
              ? t("bots.skills.noGlobalSkills")
              : t("capabilities.noMatches")}
          </div>
        ) : (
          visibleSkills.map((skill, index) => {
            const rowKey = skillRowKey(skill);
            const warningLabel = skill.overriddenBy
              ? t("capabilities.skills.overriddenBy", {
                  dir: skill.overriddenBy.dir,
                })
              : skill.shadowedBy
                ? t("capabilities.skills.shadowedBy", {
                    winner: skill.shadowedBy,
                  })
                : skill.diagnostics && skill.diagnostics.length > 0
                  ? t("bots.skills.diagnostics.count", {
                      count: skill.diagnostics.length,
                    })
                  : undefined;

            return (
              <Fragment key={rowKey}>
                {index > 0 ? <SettingSeparator /> : null}
                <SettingItem
                  className="transition-colors hover:bg-accent/50"
                  variant="muted"
                >
                  <button
                    className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 text-left focus-visible:rounded-sm focus-visible:outline-1 focus-visible:outline-ring"
                    onClick={() => {
                      if (
                        skill.origin.kind === "plugin" &&
                        onOpenOwningPlugin
                      ) {
                        onOpenOwningPlugin(skill.origin.installId);
                        return;
                      }
                      if (
                        skill.origin.kind === "registry" &&
                        skill.managedPlugin &&
                        onManageRegistrySkill
                      ) {
                        onManageRegistrySkill(skill.managedPlugin);
                        return;
                      }
                      onSelectSkillKey(rowKey);
                    }}
                    type="button"
                  >
                    <span className="line-clamp-1 flex w-fit flex-wrap items-center gap-2 text-sm leading-snug">
                      <span
                        className={
                          skill.enabled
                            ? "font-medium"
                            : "font-medium text-muted-foreground"
                        }
                      >
                        {skill.name}
                      </span>
                      <CapabilityOriginBadge
                        hostDir={
                          skill.origin.kind === "host"
                            ? skill.origin.dir
                            : undefined
                        }
                        isLocalDev={
                          (skill.origin.kind === "registry" ||
                            skill.origin.kind === "plugin") &&
                          Boolean(skill.origin.localDev)
                        }
                        origin={skill.origin.kind}
                      />
                      {skill.origin.kind === "plugin" ? (
                        <Badge className="font-normal" variant="outline">
                          {t("capabilities.skills.fromPlugin", {
                            plugin: skill.origin.pluginName,
                          })}
                        </Badge>
                      ) : null}
                      {skill.disambiguatedName ? (
                        <Badge
                          className="border-info/30 bg-info/10 font-mono font-normal text-info"
                          variant="outline"
                        >
                          {t("capabilities.skills.disambiguatedAs", {
                            name: skill.disambiguatedName,
                          })}
                        </Badge>
                      ) : null}
                      {warningLabel ? (
                        <span
                          className="inline-flex items-center gap-1 text-warning text-xs"
                          title={warningLabel}
                        >
                          <TriangleAlertIcon aria-hidden className="size-3.5" />
                          <span className="sr-only">{warningLabel}</span>
                        </span>
                      ) : null}
                    </span>
                    {skill.description ? (
                      <span className="line-clamp-2 truncate text-left font-normal text-muted-foreground text-xs leading-normal">
                        {skill.description}
                      </span>
                    ) : null}
                  </button>

                  <SettingItemActions className="flex shrink-0 items-center gap-1.5">
                    {skill.origin.kind === "builtin" ? (
                      <>
                        <span className="px-2 text-muted-foreground text-xs">
                          {t("capabilities.bots.allCount")}
                        </span>
                        <Badge
                          className="shrink-0 font-normal"
                          variant="outline"
                        >
                          {t("capabilities.skills.alwaysOn")}
                        </Badge>
                      </>
                    ) : skill.origin.kind === "plugin" ? (
                      (() => {
                        const pluginInstallId = skill.origin.installId;
                        return (
                          <Button
                            onClick={() => {
                              onOpenOwningPlugin?.(pluginInstallId);
                            }}
                            size="sm"
                            type="button"
                            variant="outline"
                          >
                            <ExternalLinkIcon
                              aria-hidden
                              className="size-3.5"
                            />
                            {t("capabilities.skills.openPlugin")}
                          </Button>
                        );
                      })()
                    ) : skill.origin.kind === "registry" &&
                      skill.managedPlugin ? (
                      <>
                        {skill.managedPlugin.record.installMode ===
                        "managed-copy" ? (
                          <Button
                            onClick={() => {
                              onUpgradeRegistrySkill?.(skill.managedPlugin!);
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
                            onManageRegistrySkill?.(skill.managedPlugin!);
                          }}
                          size="sm"
                          type="button"
                          variant="ghost"
                        >
                          <Settings2Icon aria-hidden className="size-3.5" />
                          {t("capabilities.skills.manage")}
                        </Button>
                        <Button
                          aria-label={`${t("capabilities.plugins.actions.uninstall")} ${skill.name}`}
                          onClick={() => {
                            onUninstallRegistrySkill?.(skill.managedPlugin!);
                          }}
                          size="icon-sm"
                          type="button"
                          variant="ghost"
                        >
                          <Trash2Icon className="size-3.5" />
                        </Button>
                        {onToggleManagedPluginBot ? (
                          <BotAssignmentPopover
                            bots={bots}
                            busyBotIds={busyBotIds}
                            isAllMode={(bot) => bot.plugins?.mode === "all"}
                            isUsing={(bot) =>
                              isBotUsingPlugin(
                                bot.plugins,
                                skill.managedPlugin!.record.installId,
                                skill.managedPlugin!.record.defaultForAllBots,
                                skill.managedPlugin!.record.installedBy
                              )
                            }
                            label={`${t("capabilities.bots.assignTitle")} ${skill.name}`}
                            onToggle={(bot, checked) => {
                              onToggleManagedPluginBot(
                                skill.managedPlugin!.record.installId,
                                bot,
                                checked
                              );
                            }}
                          />
                        ) : null}
                        <Switch
                          aria-label={`${t("capabilities.skills.enabled")} ${skill.name}`}
                          checked={skill.managedPlugin.record.enabled}
                          disabled={isToggling}
                          onCheckedChange={(checked) => {
                            onToggleManagedPluginEnabled?.(
                              skill.managedPlugin!.record.installId,
                              checked
                            );
                          }}
                        />
                      </>
                    ) : (
                      <>
                        <BotAssignmentPopover
                          bots={bots}
                          busyBotIds={busyBotIds}
                          isAllMode={(bot) => bot.skills.globalMode === "all"}
                          isUsing={(bot) =>
                            isBotUsingGlobalSkill(bot.skills, skill.name)
                          }
                          label={`${t("capabilities.bots.assignTitle")} ${skill.name}`}
                          onToggle={(bot, checked) => {
                            onToggleBot(skill.name, bot, checked);
                          }}
                        />
                        <Switch
                          aria-label={`${t("capabilities.skills.enabled")} ${skill.name}`}
                          checked={skill.enabled}
                          disabled={isToggling}
                          onCheckedChange={(checked) => {
                            onToggleEnabled(skill.name, checked);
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

      <SkillDetailDialog
        bots={bots}
        busyBotIds={busyBotIds}
        isToggling={isToggling}
        onOpenChange={(open) => {
          if (!open) {
            onSelectSkillKey(null);
          }
        }}
        onToggleBot={onToggleBot}
        onToggleEnabled={onToggleEnabled}
        skill={selectedSkill}
      />
    </div>
  );
}

export function CapabilitiesSkillsSection() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchQuery, setSearchQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<SkillSourceFilter>("all");
  const [selectedSkillKey, setSelectedSkillKey] = useState<string | null>(null);
  const [drawerPluginId, setDrawerPluginId] = useState<string | null>(null);
  const [upgradeTarget, setUpgradeTarget] = useState<PluginOverviewItem | null>(
    null
  );
  const [uninstallTarget, setUninstallTarget] =
    useState<PluginOverviewItem | null>(null);

  const skillsQuery = useQuery({
    queryKey: ["capabilities-skills"],
    queryFn: async () => await client.skill.listGlobal(),
  });

  const pluginsQuery = useQuery({
    queryKey: ["plugins"],
    queryFn: async () => await client.plugin.list(),
  });

  const diagnosticsQuery = useQuery({
    queryKey: ["plugin-diagnostics-global"],
    queryFn: async () => await client.plugin.diagnosticsGlobal(),
  });

  const assignmentsQuery = useQuery({
    queryKey: ["capability-assignments"],
    queryFn: async () => await client.bot.listCapabilityAssignments(),
  });

  const projectsQuery = useQuery({
    queryKey: ["list_projects"],
    queryFn: async () => await client.project.list(),
  });

  const toggleGlobalMutation = useMutation({
    mutationFn: async (input: { name: string; enabled: boolean }) =>
      await client.skill.setGlobalEnabled(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["capabilities-skills"] });
      void queryClient.invalidateQueries({ queryKey: ["settings"] });
      void queryClient.invalidateQueries({ queryKey: ["bot-skills"] });
      void queryClient.invalidateQueries({
        queryKey: ["listSessionResources"],
      });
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

  const hostAndBuiltinSkills = useMemo(
    () => skillsQuery.data?.skills ?? [],
    [skillsQuery.data?.skills]
  );
  const plugins = useMemo(
    () => pluginsQuery.data?.items ?? [],
    [pluginsQuery.data?.items]
  );
  const globalPluginDiagnostics = useMemo(
    () => diagnosticsQuery.data?.items ?? [],
    [diagnosticsQuery.data?.items]
  );
  const roots = skillsQuery.data?.roots ?? [];
  const diagnostics = skillsQuery.data?.diagnostics ?? [];
  const bots = assignmentsQuery.data?.bots ?? [];
  const projects = projectsQuery.data?.projects ?? [];

  const unifiedSkills = useMemo(
    () =>
      buildUnifiedCapabilitySkills(
        hostAndBuiltinSkills,
        plugins,
        globalPluginDiagnostics
      ),
    [hostAndBuiltinSkills, plugins, globalPluginDiagnostics]
  );

  const allHostSkillNames = hostAndBuiltinSkills
    .filter((skill) => skill.origin.kind === "host")
    .map((skill) => skill.name);

  const handleOpenRoot = async (root: GlobalSkillRootRow) => {
    const outcome = await openLocalPath(root.path);
    if (outcome === "copied") {
      toast(t("bots.paths.copied"), { description: root.path });
    }
  };

  const { busyBotIds: busySkillBotIds, toggle: toggleBot } =
    useCapabilityBotToggle({
      botQueryKey: "bot-skills",
      save: async (skillName, bot, checked) => {
        const { skills: nextSkills, modeChangedFromAll } =
          computeNextBotSkillsConfig(
            bot.skills,
            skillName,
            checked,
            allHostSkillNames
          );
        await client.bot.update({ botId: bot.id, skills: nextSkills });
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

  const combinedBusyBotIds = useMemo(
    () => new Set([...busySkillBotIds, ...busyPluginBotIds]),
    [busySkillBotIds, busyPluginBotIds]
  );

  const drawerPlugin =
    drawerPluginId === null
      ? null
      : (plugins.find((p) => p.record.installId === drawerPluginId) ?? null);

  return (
    <>
      <CapabilitiesSkillsView
        bots={bots}
        busyBotIds={combinedBusyBotIds}
        diagnostics={diagnostics}
        isFetching={skillsQuery.isFetching || pluginsQuery.isFetching}
        isLoading={skillsQuery.isLoading}
        isToggling={
          toggleGlobalMutation.isPending || togglePluginMutation.isPending
        }
        onManageRegistrySkill={(plugin) => {
          setDrawerPluginId(plugin.record.installId);
        }}
        onOpenOwningPlugin={(installId) => {
          void navigate({
            to: "/capabilities/plugins",
            search: { plugin: installId, tab: "components" },
          });
        }}
        onOpenRoot={(root) => {
          void handleOpenRoot(root);
        }}
        onRefresh={() => {
          void skillsQuery.refetch();
          void pluginsQuery.refetch();
        }}
        onSearchChange={setSearchQuery}
        onSelectSkillKey={setSelectedSkillKey}
        onSourceFilterChange={setSourceFilter}
        onToggleBot={(skillName, bot, checked) => {
          void toggleBot(skillName, bot, checked);
        }}
        onToggleEnabled={(name, enabled) => {
          toggleGlobalMutation.mutate({ name, enabled });
        }}
        onToggleManagedPluginBot={(installId, bot, checked) => {
          void togglePluginBot(installId, bot, checked);
        }}
        onToggleManagedPluginEnabled={(installId, enabled) => {
          togglePluginMutation.mutate({ installId, enabled });
        }}
        onUninstallRegistrySkill={setUninstallTarget}
        onUpgradeRegistrySkill={setUpgradeTarget}
        roots={roots}
        searchQuery={searchQuery}
        selectedSkillKey={selectedSkillKey}
        skills={unifiedSkills}
        sourceFilter={sourceFilter}
      />

      <PluginDrawer
        bots={bots}
        globalDiagnostics={globalPluginDiagnostics}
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
    </>
  );
}
