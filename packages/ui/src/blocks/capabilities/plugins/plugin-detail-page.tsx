import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { getErrorMessage } from "@workspace/shared/errors";
import type { CapabilityScope } from "@workspace/shared/plugin";
import { Island, IslandGroup } from "@workspace/ui/blocks/island";
import { Badge } from "@workspace/ui/components/badge";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@workspace/ui/components/breadcrumb";
import { Button } from "@workspace/ui/components/button";
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@workspace/ui/components/popover";
import {
  SidebarTriggerSlot,
  useSidebar,
} from "@workspace/ui/components/sidebar";
import { Spinner } from "@workspace/ui/components/spinner";
import { Switch } from "@workspace/ui/components/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
} from "@workspace/ui/components/table";
import { toast } from "@workspace/ui/components/toast";
import {
  ArrowUpRightIcon,
  BotIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  GlobeIcon,
  LayersIcon,
  PackageIcon,
  PuzzleIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "@workspace/ui/icons";
import { isDesktopShell } from "@workspace/ui/lib/desktop";
import { client } from "@workspace/ui/lib/orpc";
import { cn } from "@workspace/ui/lib/utils";
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { CapabilityAssignmentBot } from "../bot-assignment";
import {
  computeNextBotPluginsConfig,
  isBotUsingPlugin,
} from "../bot-assignment";
import {
  BotAssignmentChecklist,
  useCapabilityBotToggle,
} from "../bot-assignment-popover";
import { CapabilityOriginBadge, PluginHealthBadge } from "./plugin-badges";
import { PluginComponentsTab } from "./plugin-components-tab";
import { PluginConfigTab } from "./plugin-config-tab";
import type { PluginScopeOption } from "./plugin-config-tab";
import type { PluginDetailSearch } from "./plugin-detail-search";
import { PluginDiagnosticsTab } from "./plugin-diagnostics-tab";
import {
  formatPinLabel,
  invalidatePluginQueries,
  pluginDisplayName,
  resolvePluginHealthState,
} from "./plugin-queries";
import type { PluginOverviewItem } from "./plugin-queries";
import { PluginUninstallDialog } from "./plugin-uninstall-dialog";
import { PluginUpgradeDialog } from "./plugin-upgrade-dialog";

const DESTRUCTIVE_FILL_CLASS =
  "bg-destructive text-destructive-foreground hover:bg-destructive/90 dark:bg-destructive dark:hover:bg-destructive/90";

type PluginDetailSection = "skills" | "mcpServers" | "hooks" | "extensions";

const SECTION_IDS = {
  components: "plugin-components",
  config: "plugin-config",
  diagnostics: "plugin-diagnostics",
} as const;

function pluginSection(
  plugin: PluginOverviewItem,
  section: PluginDetailSection
): PluginOverviewItem {
  if (section === "extensions") {
    return {
      ...plugin,
      hookCount: 0,
      hooks: [],
      mcpServers: [],
      skills: [],
    };
  }

  const manifest = plugin.manifest ? structuredClone(plugin.manifest) : null;
  if (manifest) {
    delete manifest.themes;
    delete manifest.ui;
    delete manifest.templates;
  }

  return {
    ...plugin,
    hookCount: section === "hooks" ? plugin.hookCount : 0,
    hooks: section === "hooks" ? plugin.hooks : [],
    manifest,
    mcpServers: section === "mcpServers" ? plugin.mcpServers : [],
    skills: section === "skills" ? plugin.skills : [],
  };
}

function countExtensions(plugin: PluginOverviewItem): number {
  const ui = plugin.manifest?.ui;
  return (
    (plugin.manifest?.themes?.length ?? 0) +
    (ui?.toolViews?.length ?? 0) +
    (ui?.panelTabs?.length ?? 0) +
    (ui?.pages?.length ?? 0) +
    (plugin.manifest?.templates?.bots?.length ?? 0) +
    (plugin.manifest?.templates?.automations?.length ?? 0)
  );
}

function createRepoLocalPlugin(canonicalId: string): PluginOverviewItem {
  return {
    record: {
      activeRevision: "local",
      canonicalId,
      defaultForAllBots: false,
      dependents: [],
      disabledComponents: [],
      enabled: true,
      errorSummary: null,
      format: "aify-native",
      installId: "",
      installMode: "local-link",
      installedAt: 0,
      installedBy: "operator",
      kind: "plugin",
      localPath: null,
      pin: {},
      previousRevision: null,
      runtimeName: null,
      source: { kind: "local", locator: canonicalId },
      status: "active",
      updatedAt: 0,
    },
    componentDiagnostics: [],
    dataDir: "",
    hookCount: 0,
    hooks: [],
    manifest: null,
    mcpServers: [],
    skills: [],
    warnings: [],
  };
}

function SectionHeader({
  count,
  title,
}: {
  readonly count?: number;
  readonly title: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <h2 className="font-semibold text-base">{title}</h2>
      {count === undefined ? null : (
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-muted-foreground text-xs tabular-nums">
          {count}
        </span>
      )}
    </div>
  );
}

function MetaRow({
  icon,
  label,
  mono = false,
  value,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly mono?: boolean;
  readonly value: string;
}) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableHead
        className="h-auto w-36 border-r border-border px-4 py-2.5 text-sm font-normal text-muted-foreground sm:w-56"
        scope="row"
      >
        <span className="flex items-center gap-2">
          <span className="flex shrink-0 [&_svg]:size-4">{icon}</span>
          {label}
        </span>
      </TableHead>
      <TableCell
        className={cn(
          "whitespace-normal break-all px-4 py-2.5",
          mono && "font-mono text-xs"
        )}
      >
        {value}
      </TableCell>
    </TableRow>
  );
}

function PluginPageHeader({
  enable,
  title,
}: {
  readonly enable?: {
    readonly ariaLabel: string;
    readonly checked: boolean;
    readonly disabled: boolean;
    readonly onCheckedChange: (checked: boolean) => void;
  };
  readonly title: string;
}) {
  const { t } = useTranslation();
  const { state: sidebarState } = useSidebar();
  const sidebarCollapsed = sidebarState === "collapsed";
  const clearsWindowControls = isDesktopShell && sidebarCollapsed;
  const showsSidebarTrigger = !isDesktopShell || sidebarCollapsed;

  return (
    <header
      className={cn(
        "flex h-14 shrink-0 items-center gap-2 px-4 sm:px-5",
        clearsWindowControls ? "pl-20" : undefined
      )}
    >
      <SidebarTriggerSlot shown={showsSidebarTrigger} />
      <Breadcrumb className="min-w-0 flex-1">
        <BreadcrumbList className="flex-nowrap gap-1">
          <BreadcrumbItem className="shrink-0">
            <Link
              className="transition-colors hover:text-foreground"
              to="/capabilities"
            >
              {t("capabilities.title")}
            </Link>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem className="shrink-0">
            <Link
              className="transition-colors hover:text-foreground"
              to="/capabilities/plugins"
            >
              {t("capabilities.sections.plugins")}
            </Link>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem className="min-w-0">
            <BreadcrumbPage className="truncate font-medium">
              {title}
            </BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      {enable === undefined ? null : (
        <Switch
          aria-label={enable.ariaLabel}
          checked={enable.checked}
          disabled={enable.disabled}
          onCheckedChange={enable.onCheckedChange}
          size="sm"
        />
      )}
    </header>
  );
}

function PluginIsland({ children }: { readonly children: ReactNode }) {
  return (
    <IslandGroup orientation="horizontal">
      <Island
        className="flex min-h-0 flex-col overflow-hidden"
        defaultSize="100%"
      >
        {children}
      </Island>
    </IslandGroup>
  );
}

function PluginPageFrame({
  children,
  enable,
  title,
}: {
  readonly children: ReactNode;
  readonly enable?: {
    readonly ariaLabel: string;
    readonly checked: boolean;
    readonly disabled: boolean;
    readonly onCheckedChange: (checked: boolean) => void;
  };
  readonly title: string;
}) {
  return (
    <PluginIsland>
      <div className="flex h-full min-h-0 flex-col">
        <PluginPageHeader enable={enable} title={title} />
        <div className="scroll-fade min-h-0 flex-1 overflow-y-auto">
          {children}
        </div>
      </div>
    </PluginIsland>
  );
}

function PageLoading() {
  const { t } = useTranslation();
  return (
    <PluginIsland>
      <div className="flex h-full items-center justify-center gap-2 text-muted-foreground text-sm">
        <Spinner className="size-4" />
        {t("capabilities.loading")}
      </div>
    </PluginIsland>
  );
}

function PluginNotFound({ title }: { readonly title: string }) {
  const { t } = useTranslation();
  return (
    <PluginPageFrame title={title}>
      <div className="flex h-full items-center justify-center p-6 text-center">
        <div className="flex flex-col gap-1.5">
          <p className="font-medium text-sm">
            {t("capabilities.plugins.detail.notFound")}
          </p>
          <p className="text-muted-foreground text-xs">
            {t("capabilities.plugins.detail.notFoundHint")}
          </p>
        </div>
      </div>
    </PluginPageFrame>
  );
}

type PluginDetailContentProps = {
  readonly bots: readonly CapabilityAssignmentBot[];
  readonly plugin: PluginOverviewItem;
  readonly projects: readonly PluginScopeOption[];
  readonly search: PluginDetailSearch;
};

function PluginDetailContent({
  bots,
  plugin,
  projects,
  search,
}: PluginDetailContentProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const name = pluginDisplayName(plugin);
  const { installId } = plugin.record;
  const [scope, setScope] = useState<CapabilityScope>(
    search.scope ?? "operator"
  );
  const [botId, setBotId] = useState<string | undefined>(search.botId);
  const [projectId, setProjectId] = useState<string | undefined>(
    search.projectId
  );
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [uninstallOpen, setUninstallOpen] = useState(false);

  useEffect(() => {
    setScope(search.scope ?? "operator");
    setBotId(search.botId);
    setProjectId(search.projectId);
  }, [search.botId, search.projectId, search.scope]);

  useEffect(() => {
    if (botId === undefined && bots[0] !== undefined) {
      setBotId(bots[0].id);
    }
  }, [botId, bots]);

  useEffect(() => {
    if (projectId === undefined && projects[0] !== undefined) {
      setProjectId(projects[0].id);
    }
  }, [projectId, projects]);

  useEffect(() => {
    if (search.tab === undefined) {
      return;
    }
    const target = document.querySelector(`#${SECTION_IDS[search.tab]}`);
    const frame = window.requestAnimationFrame(() => {
      target?.scrollIntoView({ block: "start" });
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [search.tab]);

  const diagnosticsQuery = useQuery({
    queryKey: ["plugin-diagnostics-global"],
    queryFn: async () => await client.plugin.diagnosticsGlobal(),
  });
  const contextDiagnosticsQuery = useQuery({
    queryKey: ["plugin-diagnostics-context", "", botId ?? "", projectId ?? ""],
    enabled: Boolean(botId || projectId),
    queryFn: async () =>
      await client.plugin.diagnosticsContext({
        ...(botId ? { botId } : {}),
        ...(projectId ? { projectId } : {}),
      }),
  });

  const toggleEnabledMutation = useMutation({
    mutationFn: async (input: { enabled: boolean }) =>
      await client.plugin.setEnabled({ enabled: input.enabled, installId }),
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const reloadMutation = useMutation({
    mutationFn: async () => await client.plugin.reload({ installId }),
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const { busyBotIds, toggle: toggleBot } = useCapabilityBotToggle({
    botQueryKey: "plugin-diagnostics-context",
    save: async (_installId, bot, checked) => {
      const { plugins: nextPlugins } = computeNextBotPluginsConfig(
        bot.plugins,
        installId,
        checked,
        plugin.record.defaultForAllBots
      );
      await client.bot.update({ botId: bot.id, plugins: nextPlugins });
      return {};
    },
  });

  const isUsing = (bot: CapabilityAssignmentBot): boolean =>
    isBotUsingPlugin(
      bot.plugins,
      installId,
      plugin.record.defaultForAllBots,
      plugin.record.installedBy
    );
  const assignedCount = bots.filter(isUsing).length;
  const botTrigger =
    bots.length > 0 && assignedCount === bots.length
      ? t("capabilities.bots.allCount")
      : assignedCount === 0
        ? t("capabilities.bots.noneCount")
        : t("capabilities.bots.count", { count: assignedCount });

  const globalDiagnostics = diagnosticsQuery.data?.items ?? [];
  const contextDiagnostics = contextDiagnosticsQuery.data?.items ?? [];
  const health = resolvePluginHealthState(plugin, globalDiagnostics);
  const skillsPlugin = pluginSection(plugin, "skills");
  const mcpPlugin = pluginSection(plugin, "mcpServers");
  const hooksPlugin = pluginSection(plugin, "hooks");
  const extensionPlugin = pluginSection(plugin, "extensions");
  const extensionCount = countExtensions(plugin);
  const isMutating =
    toggleEnabledMutation.isPending || reloadMutation.isPending;
  const version = formatPinLabel(
    plugin.record.pin,
    t("capabilities.plugins.pinLocal")
  );
  const sourceKind = t(
    `capabilities.plugins.detail.sourceKinds.${plugin.record.source.kind}`
  );
  const installMode = t(
    `capabilities.plugins.detail.installModes.${plugin.record.installMode}`
  );

  const openConfig = (nextScope?: CapabilityScope, scopeId?: string) => {
    if (nextScope !== undefined) {
      setScope(nextScope);
      if (nextScope === "bot" && scopeId !== undefined) {
        setBotId(scopeId);
      }
      if (nextScope === "project" && scopeId !== undefined) {
        setProjectId(scopeId);
      }
    }
    window.requestAnimationFrame(() => {
      document
        .querySelector(`#${SECTION_IDS.config}`)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  return (
    <>
      <PluginPageFrame
        enable={{
          ariaLabel: t("capabilities.plugins.enableLabel", { name }),
          checked: plugin.record.enabled,
          disabled: isMutating,
          onCheckedChange: (checked) => {
            toggleEnabledMutation.mutate({ enabled: checked });
          },
        }}
        title={name}
      >
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-[clamp(0.75rem,3vw,2.5rem)] pt-6 pb-16">
          <section className="flex flex-col gap-4">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-3">
                <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-muted text-foreground">
                  <PuzzleIcon className="size-5" />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="font-semibold text-2xl leading-none tracking-tight">
                      {name}
                    </h1>
                    {plugin.record.enabled ? (
                      <PluginHealthBadge health={health} />
                    ) : (
                      <>
                        <Badge variant="secondary">
                          {t("capabilities.plugins.detail.disabled")}
                        </Badge>
                        {health === "active" ? null : (
                          <PluginHealthBadge health={health} />
                        )}
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {plugin.record.installMode === "builtin" ? null : plugin.record
                    .installMode === "local-link" ? (
                  <Button
                    disabled={isMutating}
                    onClick={() => {
                      reloadMutation.mutate();
                    }}
                    size="sm"
                    type="button"
                  >
                    <RefreshCwIcon aria-hidden className="size-3.5" />
                    {t("capabilities.plugins.actions.reload")}
                  </Button>
                ) : (
                  <Button
                    disabled={isMutating}
                    onClick={() => {
                      setUpgradeOpen(true);
                    }}
                    size="sm"
                    type="button"
                  >
                    <ArrowUpRightIcon aria-hidden className="size-3.5" />
                    {t("capabilities.plugins.actions.upgrade")}
                  </Button>
                )}

                <Popover>
                  <PopoverTrigger
                    render={
                      <Button
                        aria-label={`${t("capabilities.bots.assignTitle")} ${name}`}
                        size="sm"
                        type="button"
                        variant="outline"
                      />
                    }
                  >
                    <BotIcon aria-hidden className="size-3.5" />
                    <span>{botTrigger}</span>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-64">
                    <PopoverHeader>
                      <PopoverTitle className="text-muted-foreground text-xs">
                        {t("capabilities.bots.assignTitle")}
                      </PopoverTitle>
                    </PopoverHeader>
                    <BotAssignmentChecklist
                      bots={bots}
                      busyBotIds={busyBotIds}
                      isAllMode={(bot) => bot.plugins?.mode === "all"}
                      isUsing={isUsing}
                      onToggle={(bot, checked) => {
                        void toggleBot(installId, bot, checked);
                      }}
                    />
                  </PopoverContent>
                </Popover>

                {plugin.record.installMode === "builtin" ? null : (
                  <Button
                    className={DESTRUCTIVE_FILL_CLASS}
                    disabled={isMutating}
                    onClick={() => {
                      setUninstallOpen(true);
                    }}
                    size="sm"
                    type="button"
                    variant="destructive"
                  >
                    <Trash2Icon aria-hidden className="size-3.5" />
                    {t("capabilities.plugins.actions.uninstall")}
                  </Button>
                )}
              </div>
            </div>

            {plugin.manifest?.description ? (
              <div className="flex max-w-3xl flex-col gap-3">
                <p className="text-muted-foreground text-sm leading-relaxed">
                  {plugin.manifest.description}
                </p>
              </div>
            ) : null}
          </section>

          <section className="flex flex-col gap-3">
            <SectionHeader title={t("capabilities.plugins.detail.details")} />
            <Table
              className="table-fixed"
              containerClassName="rounded-lg bg-card"
            >
              <TableBody>
                <MetaRow
                  icon={<GlobeIcon />}
                  label={t("capabilities.plugins.detail.source")}
                  value={sourceKind}
                />
                <MetaRow
                  icon={<PackageIcon />}
                  label={t("capabilities.plugins.detail.version")}
                  value={version}
                />
                <MetaRow
                  icon={<LayersIcon />}
                  label={t("capabilities.plugins.detail.installMode")}
                  value={installMode}
                />
                <MetaRow
                  icon={<FileTextIcon />}
                  label={t("capabilities.plugins.detail.canonicalId")}
                  mono
                  value={plugin.record.canonicalId}
                />
                <MetaRow
                  icon={<FolderIcon />}
                  label={t("capabilities.plugins.detail.dataDir")}
                  mono
                  value={plugin.dataDir}
                />
                {plugin.record.localPath ? (
                  <MetaRow
                    icon={<FolderOpenIcon />}
                    label={t("capabilities.plugins.detail.localPath")}
                    mono
                    value={plugin.record.localPath}
                  />
                ) : null}
              </TableBody>
            </Table>
          </section>

          <div className="flex flex-col gap-8" id={SECTION_IDS.components}>
            {plugin.skills.length > 0 ? (
              <section className="flex flex-col gap-3">
                <SectionHeader
                  count={plugin.skills.length}
                  title={t("capabilities.plugins.detail.skills")}
                />
                <PluginComponentsTab
                  globalDiagnostics={globalDiagnostics}
                  plugin={skillsPlugin}
                />
              </section>
            ) : null}

            {plugin.mcpServers.length > 0 ? (
              <section className="flex flex-col gap-3">
                <SectionHeader
                  count={plugin.mcpServers.length}
                  title={t("capabilities.plugins.detail.mcpServers")}
                />
                <PluginComponentsTab
                  globalDiagnostics={globalDiagnostics}
                  plugin={mcpPlugin}
                />
              </section>
            ) : null}

            {plugin.hooks.length > 0 ? (
              <section className="flex flex-col gap-3">
                <SectionHeader
                  count={plugin.hooks.length}
                  title={t("capabilities.plugins.detail.hooks")}
                />
                <PluginComponentsTab
                  globalDiagnostics={globalDiagnostics}
                  plugin={hooksPlugin}
                />
              </section>
            ) : null}

            {extensionCount > 0 ? (
              <section className="flex flex-col gap-3">
                <SectionHeader
                  count={extensionCount}
                  title={t("capabilities.plugins.detail.extensions")}
                />
                <PluginComponentsTab
                  globalDiagnostics={globalDiagnostics}
                  plugin={extensionPlugin}
                />
              </section>
            ) : null}
          </div>

          <section className="flex flex-col gap-3" id={SECTION_IDS.config}>
            <SectionHeader title={t("capabilities.plugins.detail.config")} />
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
          </section>

          <section className="flex flex-col gap-3" id={SECTION_IDS.diagnostics}>
            <SectionHeader
              title={t("capabilities.plugins.detail.diagnostics")}
            />
            <PluginDiagnosticsTab
              contextDiagnostics={contextDiagnostics}
              globalDiagnostics={globalDiagnostics}
              onOpenConfigTab={openConfig}
              onOpenUpgrade={() => {
                setUpgradeOpen(true);
              }}
              plugin={plugin}
            />
          </section>
        </div>
      </PluginPageFrame>

      <PluginUpgradeDialog
        onOpenChange={setUpgradeOpen}
        open={upgradeOpen}
        plugin={plugin}
      />
      <PluginUninstallDialog
        onOpenChange={setUninstallOpen}
        onUninstalled={() => {
          void navigate({
            replace: true,
            to: "/capabilities/plugins",
          });
        }}
        open={uninstallOpen}
        plugin={plugin}
      />
    </>
  );
}

/** One installed Plugin, with its configuration, components, and diagnostics on one page. */
export function PluginDetailPage({
  installId,
  search,
}: {
  readonly installId: string;
  readonly search: PluginDetailSearch;
}) {
  const pluginsQuery = useQuery({
    queryKey: ["plugins"],
    queryFn: async () => await client.plugin.list(),
  });
  const assignmentsQuery = useQuery({
    queryKey: ["capability-assignments"],
    queryFn: async () => await client.bot.listCapabilityAssignments(),
  });
  const projectsQuery = useQuery({
    queryKey: ["list_projects"],
    queryFn: async () => await client.project.list(),
  });
  const bots = useMemo(
    () => assignmentsQuery.data?.bots ?? [],
    [assignmentsQuery.data?.bots]
  );
  const projects = useMemo(
    () => projectsQuery.data?.projects ?? [],
    [projectsQuery.data?.projects]
  );

  const plugin =
    pluginsQuery.data?.items.find(
      (item) => item.record.installId === installId
    ) ?? null;

  if (pluginsQuery.isPending) {
    return <PageLoading />;
  }

  if (plugin === null) {
    return <PluginNotFound title={installId} />;
  }

  return (
    <PluginDetailContent
      bots={bots}
      plugin={plugin}
      projects={projects}
      search={search}
    />
  );
}

/** Configuration-only page for a repository-local Plugin without an Install Record. */
export function RepoLocalPluginPage({
  canonicalId,
  search,
}: {
  readonly canonicalId: string;
  readonly search: PluginDetailSearch;
}) {
  const { t } = useTranslation();
  const assignmentsQuery = useQuery({
    queryKey: ["capability-assignments"],
    queryFn: async () => await client.bot.listCapabilityAssignments(),
  });
  const projectsQuery = useQuery({
    queryKey: ["list_projects"],
    queryFn: async () => await client.project.list(),
  });
  const [scope, setScope] = useState<CapabilityScope>(
    search.scope ?? "operator"
  );
  const [botId, setBotId] = useState<string | undefined>(search.botId);
  const [projectId, setProjectId] = useState<string | undefined>(
    search.projectId
  );
  const plugin = useMemo(
    () => createRepoLocalPlugin(canonicalId),
    [canonicalId]
  );
  const bots = useMemo(
    () => assignmentsQuery.data?.bots ?? [],
    [assignmentsQuery.data?.bots]
  );
  const projects = useMemo(
    () => projectsQuery.data?.projects ?? [],
    [projectsQuery.data?.projects]
  );

  useEffect(() => {
    setScope(search.scope ?? "operator");
    setBotId(search.botId);
    setProjectId(search.projectId);
  }, [search.botId, search.projectId, search.scope]);

  useEffect(() => {
    if (botId === undefined && bots[0] !== undefined) {
      setBotId(bots[0].id);
    }
  }, [botId, bots]);

  useEffect(() => {
    if (projectId === undefined && projects[0] !== undefined) {
      setProjectId(projects[0].id);
    }
  }, [projectId, projects]);

  if (canonicalId.length === 0) {
    return <PluginNotFound title={t("capabilities.plugins.detail.notFound")} />;
  }

  return (
    <PluginPageFrame title={canonicalId}>
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-[clamp(0.75rem,3vw,2.5rem)] pt-6 pb-16">
        <section className="flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-muted text-foreground">
              <PuzzleIcon className="size-5" />
            </span>
            <div className="flex min-w-0 flex-col gap-1.5">
              <h1 className="font-semibold text-2xl leading-none tracking-tight">
                {canonicalId}
              </h1>
              <div>
                <CapabilityOriginBadge isLocalDev={false} origin="plugin" />
              </div>
            </div>
          </div>
          <p className="max-w-3xl text-muted-foreground text-sm leading-relaxed">
            {t("capabilities.plugins.context.projectPluginsTitle")}
          </p>
        </section>

        <section className="flex flex-col gap-3" id={SECTION_IDS.config}>
          <SectionHeader title={t("capabilities.plugins.detail.config")} />
          <PluginConfigTab
            botId={botId}
            bots={bots}
            canonicalId={canonicalId}
            onBotIdChange={setBotId}
            onProjectIdChange={setProjectId}
            onScopeChange={setScope}
            plugin={plugin}
            projectId={projectId}
            projects={projects}
            scope={scope}
          />
        </section>
      </div>
    </PluginPageFrame>
  );
}
