import type { CapabilityScope } from "@workspace/shared/plugin";
import type { CapabilityAssignmentBot } from "@workspace/ui/blocks/capabilities/bot-assignment";
import { BotAssignmentChecklist } from "@workspace/ui/blocks/capabilities/bot-assignment-popover";
import { PluginComponentsTab } from "@workspace/ui/blocks/capabilities/plugins/plugin-components-tab";
import { PluginConfigTab } from "@workspace/ui/blocks/capabilities/plugins/plugin-config-tab";
import { PluginDiagnosticsTab } from "@workspace/ui/blocks/capabilities/plugins/plugin-diagnostics-tab";
import type { PluginOverviewItem } from "@workspace/ui/blocks/capabilities/plugins/plugin-queries";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@workspace/ui/components/alert-dialog";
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
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@workspace/ui/components/empty";
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@workspace/ui/components/popover";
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
  CalendarClockIcon,
  CheckIcon,
  FileTextIcon,
  FolderIcon,
  GlobeIcon,
  LayersIcon,
  PackageIcon,
  PlusIcon,
  PuzzleIcon,
  SettingsIcon,
  Trash2Icon,
} from "@workspace/ui/icons";
import { cn } from "@workspace/ui/lib/utils";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { pluginDetailPrototypeCopy } from "./plugin-detail-prototype-copy";
import {
  getPrototypePlugin,
  PROTOTYPE_PLUGIN_CONTEXT_DIAGNOSTICS,
  PROTOTYPE_PLUGIN_GLOBAL_DIAGNOSTICS,
  setPrototypePluginEnabled,
  setPrototypePluginVersion,
  subscribePrototypePlugin,
} from "./plugin-detail-prototype-mock";

const DESTRUCTIVE_FILL_CLASS =
  "bg-destructive text-destructive-foreground hover:bg-destructive/90 dark:bg-destructive dark:hover:bg-destructive/90";

type SectionKey = "skills" | "mcpServers" | "hooks" | "extensions";

function SidebarRow({
  active = false,
  children,
  icon,
}: {
  readonly active?: boolean;
  readonly children: ReactNode;
  readonly icon: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex h-8 items-center gap-2 rounded-md px-2 text-sm",
        active
          ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
          : "text-sidebar-foreground"
      )}
    >
      <span className="[&_svg]:size-4 [&_svg]:shrink-0">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </div>
  );
}

function SidebarGroupLabel({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex h-8 items-center px-2 font-medium text-sidebar-foreground/60 text-xs">
      {children}
    </div>
  );
}

function PrototypeShell({
  children,
  projectName,
  botAify,
  botReview,
}: {
  readonly botAify: string;
  readonly botReview: string;
  readonly children: ReactNode;
  readonly projectName: string;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-sidebar text-sidebar-foreground">
      <aside
        aria-hidden="true"
        className="hidden w-60 shrink-0 flex-col px-2 py-2 md:flex"
      >
        <div className="flex flex-col gap-0.5">
          <SidebarRow icon={<PlusIcon />}>{t("sessions.create")}</SidebarRow>
          <SidebarRow icon={<CalendarClockIcon />}>
            {t("automations.title")}
          </SidebarRow>
          <SidebarRow active icon={<PuzzleIcon />}>
            {t("capabilities.title")}
          </SidebarRow>
        </div>

        <div className="mt-4 flex flex-col gap-0.5">
          <SidebarGroupLabel>{t("bots.title")}</SidebarGroupLabel>
          <SidebarRow icon={<BotIcon />}>{botAify}</SidebarRow>
          <SidebarRow icon={<BotIcon />}>{botReview}</SidebarRow>
        </div>

        <div className="mt-4 flex flex-col gap-0.5">
          <SidebarGroupLabel>{t("projects.title")}</SidebarGroupLabel>
          <SidebarRow icon={<FolderIcon />}>{projectName}</SidebarRow>
        </div>

        <div className="mt-auto">
          <SidebarRow icon={<SettingsIcon />}>{t("settings.title")}</SidebarRow>
        </div>
      </aside>

      <main className="min-w-0 flex-1 bg-sidebar p-2 max-md:p-0">
        <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg bg-background text-foreground shadow-md max-md:rounded-none max-md:shadow-none">
          {children}
        </div>
      </main>
    </div>
  );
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

function usePrototypePlugin(): PluginOverviewItem {
  const [plugin, setPlugin] = useState(getPrototypePlugin);

  useEffect(
    () =>
      subscribePrototypePlugin(() => {
        setPlugin(getPrototypePlugin());
      }),
    []
  );

  return plugin;
}

function pluginSection(
  plugin: PluginOverviewItem,
  section: SectionKey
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

export function PluginDetailPrototype() {
  const { i18n, t } = useTranslation();
  const copy = pluginDetailPrototypeCopy(i18n.language);
  const plugin = usePrototypePlugin();

  const [removed, setRemoved] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updateAvailable, setUpdateAvailable] = useState(true);
  const [confirmUninstall, setConfirmUninstall] = useState(false);

  const [assignedBotIds, setAssignedBotIds] = useState<ReadonlySet<string>>(
    () => new Set(["bot-aify"])
  );
  const [scope, setScope] = useState<CapabilityScope>("operator");
  const [botId, setBotId] = useState("bot-aify");
  const [projectId, setProjectId] = useState("proj-web");

  const bots: CapabilityAssignmentBot[] = [
    {
      avatarPath: null,
      id: "bot-aify",
      mcp: { globalMode: "selected", globalServerIds: [] },
      name: copy.botNameAify,
      skills: { globalMode: "none", globalNames: [] },
    },
    {
      avatarPath: null,
      id: "bot-review",
      mcp: { globalMode: "selected", globalServerIds: [] },
      name: copy.botNameReview,
      skills: { globalMode: "none", globalNames: [] },
    },
  ];
  const projects = [{ id: "proj-web", name: copy.projectName }];

  const assignedBotCount = bots.filter((bot) =>
    assignedBotIds.has(bot.id)
  ).length;
  const botTrigger =
    assignedBotCount === bots.length
      ? t("capabilities.bots.allCount")
      : assignedBotCount === 0
        ? t("capabilities.bots.noneCount")
        : t("capabilities.bots.count", { count: assignedBotCount });

  const backToList = () => {
    toast({ description: copy.backToList, type: "info" });
  };

  const update = () => {
    if (!updateAvailable || updating) {
      return;
    }
    setUpdating(true);
    window.setTimeout(() => {
      setUpdating(false);
      setPrototypePluginVersion("0.4.4");
      setUpdateAvailable(false);
      toast({ description: copy.updated, type: "success" });
    }, 700);
  };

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
    document
      .querySelector("#plugin-config")
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const version = plugin.record.pin.version ?? plugin.manifest?.version;

  const header = (
    <header className="flex h-14 shrink-0 items-center gap-2 px-4 sm:px-5">
      <Breadcrumb className="min-w-0 flex-1">
        <BreadcrumbList className="flex-nowrap gap-1">
          <BreadcrumbItem className="shrink-0">
            <button
              className="transition-colors hover:text-foreground"
              onClick={backToList}
              type="button"
            >
              {t("capabilities.title")}
            </button>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem className="shrink-0">
            <button
              className="transition-colors hover:text-foreground"
              onClick={backToList}
              type="button"
            >
              {t("capabilities.sections.plugins")}
            </button>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem className="min-w-0">
            <BreadcrumbPage className="truncate font-medium">
              {copy.pluginName}
            </BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      {removed ? null : (
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Switch
            aria-label={t("capabilities.plugins.enableLabel", {
              name: copy.pluginName,
            })}
            checked={plugin.record.enabled}
            onCheckedChange={(checked) => {
              setPrototypePluginEnabled(checked);
              toast({
                description: checked
                  ? t("capabilities.plugins.status.active")
                  : copy.disabled,
                type: "success",
              });
            }}
            size="sm"
          />
        </div>
      )}
    </header>
  );

  if (removed) {
    return (
      <PrototypeShell
        botAify={copy.botNameAify}
        botReview={copy.botNameReview}
        projectName={copy.projectName}
      >
        {header}
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <Empty className="border-0">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Trash2Icon />
              </EmptyMedia>
              <EmptyTitle>{copy.removedTitle}</EmptyTitle>
              <EmptyDescription>{copy.removedDescription}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button
                onClick={() => {
                  setRemoved(false);
                  setPrototypePluginEnabled(true);
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                {copy.restore}
              </Button>
            </EmptyContent>
          </Empty>
        </div>
      </PrototypeShell>
    );
  }

  const skillsPlugin = pluginSection(plugin, "skills");
  const mcpPlugin = pluginSection(plugin, "mcpServers");
  const hooksPlugin = pluginSection(plugin, "hooks");
  const extensionPlugin = pluginSection(plugin, "extensions");
  const extensionCount = countExtensions(plugin);

  return (
    <>
      <PrototypeShell
        botAify={copy.botNameAify}
        botReview={copy.botNameReview}
        projectName={copy.projectName}
      >
        {header}
        <div className="scroll-fade min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-[clamp(0.75rem,3vw,2.5rem)] pt-6 pb-16">
            <section className="flex flex-col gap-4">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-3">
                  <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-muted text-foreground">
                    <FileTextIcon className="size-5" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h1 className="font-semibold text-2xl leading-none tracking-tight">
                        {copy.pluginName}
                      </h1>
                      {plugin.record.enabled ? (
                        <span className="inline-flex items-center gap-1 text-success text-xs">
                          <span className="size-1.5 rounded-full bg-success" />
                          {t("capabilities.plugins.status.active")}
                        </span>
                      ) : (
                        <Badge variant="secondary">{copy.disabled}</Badge>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    disabled={!updateAvailable || updating}
                    onClick={update}
                    size="sm"
                    type="button"
                  >
                    {updateAvailable ? (
                      <ArrowUpRightIcon aria-hidden className="size-3.5" />
                    ) : (
                      <CheckIcon aria-hidden className="size-3.5" />
                    )}
                    {updateAvailable ? copy.update : copy.upToDate}
                    {updating ? (
                      <Spinner className="size-3.5" data-icon="inline-end" />
                    ) : null}
                  </Button>

                  <Popover>
                    <PopoverTrigger
                      render={
                        <Button
                          aria-label={t("capabilities.bots.assignTitle")}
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
                        isAllMode={() => false}
                        isUsing={(bot) => assignedBotIds.has(bot.id)}
                        onToggle={(bot, checked) => {
                          setAssignedBotIds((previous) => {
                            const next = new Set(previous);
                            if (checked) {
                              next.add(bot.id);
                            } else {
                              next.delete(bot.id);
                            }
                            return next;
                          });
                          toast({
                            description: copy.assignBotUpdated,
                            type: "success",
                          });
                        }}
                      />
                    </PopoverContent>
                  </Popover>

                  <Button
                    className={DESTRUCTIVE_FILL_CLASS}
                    onClick={() => {
                      setConfirmUninstall(true);
                    }}
                    size="sm"
                    type="button"
                    variant="destructive"
                  >
                    <Trash2Icon aria-hidden className="size-3.5" />
                    {t("capabilities.plugins.actions.uninstall")}
                  </Button>
                </div>
              </div>

              <div className="flex max-w-3xl flex-col gap-3">
                <p className="text-muted-foreground text-sm leading-relaxed">
                  {copy.descriptionParagraphOne}
                </p>
                <p className="text-muted-foreground text-sm leading-relaxed">
                  {copy.descriptionParagraphTwo}
                </p>
              </div>
            </section>

            <section className="flex flex-col gap-3">
              <SectionHeader title={copy.metaTitle} />
              <Table
                className="table-fixed"
                containerClassName="rounded-lg bg-card"
              >
                <TableBody>
                  <MetaRow
                    icon={<GlobeIcon />}
                    label={copy.source}
                    value={copy.sourceValue}
                  />
                  <MetaRow
                    icon={<PackageIcon />}
                    label={copy.version}
                    value={version === undefined ? "—" : `v${version}`}
                  />
                  <MetaRow
                    icon={<LayersIcon />}
                    label={copy.installMode}
                    value={copy.installModeValue}
                  />
                  <MetaRow
                    icon={<FileTextIcon />}
                    label={copy.canonicalId}
                    mono
                    value={plugin.record.canonicalId}
                  />
                  <MetaRow
                    icon={<FolderIcon />}
                    label={copy.dataDir}
                    mono
                    value={plugin.dataDir}
                  />
                </TableBody>
              </Table>
            </section>

            <section className="flex flex-col gap-3">
              <SectionHeader
                count={plugin.skills.length}
                title={copy.skillSection}
              />
              <PluginComponentsTab
                globalDiagnostics={PROTOTYPE_PLUGIN_GLOBAL_DIAGNOSTICS}
                plugin={skillsPlugin}
              />
            </section>

            <section className="flex flex-col gap-3">
              <SectionHeader
                count={plugin.mcpServers.length}
                title={copy.mcpSection}
              />
              <PluginComponentsTab
                globalDiagnostics={PROTOTYPE_PLUGIN_GLOBAL_DIAGNOSTICS}
                plugin={mcpPlugin}
              />
            </section>

            <section className="flex flex-col gap-3">
              <SectionHeader
                count={plugin.hooks.length}
                title={copy.hookSection}
              />
              <PluginComponentsTab
                globalDiagnostics={PROTOTYPE_PLUGIN_GLOBAL_DIAGNOSTICS}
                plugin={hooksPlugin}
              />
            </section>

            {extensionCount > 0 ? (
              <section className="flex flex-col gap-3">
                <SectionHeader
                  count={extensionCount}
                  title={copy.extensionsSection}
                />
                <PluginComponentsTab
                  globalDiagnostics={PROTOTYPE_PLUGIN_GLOBAL_DIAGNOSTICS}
                  plugin={extensionPlugin}
                />
              </section>
            ) : null}

            <section className="flex flex-col gap-3" id="plugin-config">
              <SectionHeader title={copy.config} />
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

            <section className="flex flex-col gap-3">
              <SectionHeader title={copy.diagnostics} />
              <PluginDiagnosticsTab
                contextDiagnostics={PROTOTYPE_PLUGIN_CONTEXT_DIAGNOSTICS}
                globalDiagnostics={PROTOTYPE_PLUGIN_GLOBAL_DIAGNOSTICS}
                onOpenConfigTab={openConfig}
                onOpenUpgrade={update}
                plugin={plugin}
              />
            </section>
          </div>
        </div>
      </PrototypeShell>

      <AlertDialog onOpenChange={setConfirmUninstall} open={confirmUninstall}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{copy.uninstallTitle}</AlertDialogTitle>
            <AlertDialogDescription>
              {copy.uninstallBody}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{copy.uninstallCancel}</AlertDialogCancel>
            <AlertDialogAction
              className={DESTRUCTIVE_FILL_CLASS}
              onClick={() => {
                setRemoved(true);
                setConfirmUninstall(false);
                toast({ description: copy.uninstalled, type: "success" });
              }}
              variant="destructive"
            >
              {copy.uninstallConfirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
