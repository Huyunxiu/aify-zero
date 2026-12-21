import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SkillDiagnostic } from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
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
  ChevronDown,
  FolderOpenIcon,
  RefreshCwIcon,
  SearchIcon,
  TriangleAlertIcon,
} from "@workspace/ui/icons";
import { openLocalPath } from "@workspace/ui/lib/desktop";
import { client } from "@workspace/ui/lib/orpc";
import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  SettingGroup,
  SettingItem,
  SettingItemActions,
  SettingItemDescription,
  SettingItemTitle,
  SettingSeparator,
} from "../settings/setting-frame";
import {
  computeNextBotSkillsConfig,
  isBotUsingGlobalSkill,
} from "./bot-assignment";
import type { CapabilityAssignmentBot } from "./bot-assignment";
import { BotAssignmentPopover } from "./bot-assignment-popover";
import { SkillDetailDialog } from "./skill-detail-dialog";
import type { CapabilitySkillRow } from "./skill-detail-dialog";

export type SkillSourceFilter = "all" | "host" | "builtin";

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
  readonly busyBotId?: string | null;
  readonly selectedSkillName?: string | null;
  readonly onSearchChange: (value: string) => void;
  readonly onSourceFilterChange: (value: SkillSourceFilter) => void;
  readonly onRefresh: () => void;
  readonly onOpenRoot: (root: GlobalSkillRootRow) => void;
  readonly onSelectSkill: (name: string | null) => void;
  readonly onToggleEnabled: (name: string, enabled: boolean) => void;
  readonly onToggleBot: (
    skillName: string,
    bot: CapabilityAssignmentBot,
    checked: boolean
  ) => void;
};

/** Filter skills by source and free-text query against name, description, and origin directory. */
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
      skill.origin.kind === "host" ? skill.origin.dir : "builtin";
    return `${skill.name} ${skill.description} ${originText}`
      .toLocaleLowerCase()
      .includes(needle);
  });
}

/** Presentational view for the `/capabilities/skills` section. */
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
  busyBotId,
  selectedSkillName = null,
  onSearchChange,
  onSourceFilterChange,
  onRefresh,
  onOpenRoot,
  onSelectSkill,
  onToggleEnabled,
  onToggleBot,
}: CapabilitiesSkillsViewProps) {
  const { t } = useTranslation();

  const visibleSkills = filterCapabilitySkills(
    skills,
    sourceFilter,
    searchQuery
  );
  const hostCount = skills.filter(
    (skill) => skill.origin.kind === "host"
  ).length;
  const builtinCount = skills.filter(
    (skill) => skill.origin.kind === "builtin"
  ).length;
  const selectedSkill =
    selectedSkillName === null
      ? null
      : (skills.find((skill) => {
          const key = `${skill.origin.kind}:${skill.name}`;
          return key === selectedSkillName;
        }) ?? null);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto flex min-w-0 flex-wrap items-center gap-2">
          <SegmentedControl size="sm">
            {(["all", "host", "builtin"] as const).map((filter) => {
              const count =
                filter === "all"
                  ? skills.length
                  : filter === "host"
                    ? hostCount
                    : builtinCount;
              const active = sourceFilter === filter;
              return (
                <SegmentedControlItem
                  aria-pressed={active}
                  data-checked={active ? "" : undefined}
                  key={filter}
                  onClick={() => {
                    onSourceFilterChange(filter);
                  }}
                  type="button"
                >
                  {t(`capabilities.skills.filters.${filter}`)}
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {count}
                  </span>
                </SegmentedControlItem>
              );
            })}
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
            {t("capabilities.skills.openGlobalFolders")}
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

      {diagnostics.length > 0 ? (
        <div className="flex flex-col gap-1 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-warning text-xs">
          {diagnostics.map((diagnostic) => (
            <div
              className="flex items-center gap-1.5"
              key={`${diagnostic.code}:${diagnostic.name ?? ""}:${diagnostic.detail ?? ""}`}
            >
              <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
              <span>
                {diagnostic.name ? `${diagnostic.name}: ` : ""}
                {t(`bots.skills.diagnostics.${diagnostic.code}`)}
                {diagnostic.detail ? ` (${diagnostic.detail})` : ""}
              </span>
            </div>
          ))}
        </div>
      ) : null}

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
            const rowKey = `${skill.origin.kind}:${skill.name}`;
            const hasWarning =
              Boolean(skill.overriddenBy) ||
              (skill.diagnostics?.length ?? 0) > 0;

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
                      onSelectSkill(rowKey);
                    }}
                    type="button"
                  >
                    <SettingItemTitle className="flex flex-wrap items-center gap-2">
                      <span
                        className={
                          skill.enabled
                            ? "font-medium"
                            : "font-medium text-muted-foreground"
                        }
                      >
                        {skill.name}
                      </span>
                      <Badge className="font-normal" variant="secondary">
                        {skill.origin.kind === "builtin"
                          ? t("capabilities.skills.originBuiltin")
                          : skill.origin.dir}
                      </Badge>
                      {hasWarning ? (
                        <span
                          className="inline-flex items-center gap-1 text-warning text-xs"
                          title={
                            skill.overriddenBy
                              ? t("capabilities.skills.overriddenBy", {
                                  dir: skill.overriddenBy.dir,
                                })
                              : undefined
                          }
                        >
                          <TriangleAlertIcon aria-hidden className="size-3.5" />
                        </span>
                      ) : null}
                    </SettingItemTitle>
                    {skill.description ? (
                      <SettingItemDescription className="truncate">
                        {skill.description}
                      </SettingItemDescription>
                    ) : null}
                  </button>

                  <SettingItemActions className="flex shrink-0 items-center gap-2">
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
                    ) : (
                      <>
                        <BotAssignmentPopover
                          bots={bots}
                          busyBotId={busyBotId}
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
        busyBotId={busyBotId}
        isToggling={isToggling}
        onOpenChange={(open) => {
          if (!open) {
            onSelectSkill(null);
          }
        }}
        onToggleBot={onToggleBot}
        onToggleEnabled={onToggleEnabled}
        skill={selectedSkill}
      />
    </div>
  );
}

/** Container connecting `/capabilities/skills` to server queries and mutations. */
export function CapabilitiesSkillsSection() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [searchQuery, setSearchQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<SkillSourceFilter>("all");
  const [selectedSkillName, setSelectedSkillName] = useState<string | null>(
    null
  );
  const [busyBotId, setBusyBotId] = useState<string | null>(null);

  const skillsQuery = useQuery({
    queryKey: ["capabilities-skills"],
    queryFn: async () => await client.skill.listGlobal(),
  });

  const assignmentsQuery = useQuery({
    queryKey: ["capability-assignments"],
    queryFn: async () => await client.bot.listCapabilityAssignments(),
  });

  const toggleGlobalMutation = useMutation({
    mutationFn: async (input: { name: string; enabled: boolean }) =>
      await client.skill.setGlobalEnabled(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["capabilities-skills"] });
      void queryClient.invalidateQueries({ queryKey: ["settings"] });
      void queryClient.invalidateQueries({ queryKey: ["bot-skills"] });
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const skills = skillsQuery.data?.skills ?? [];
  const roots = skillsQuery.data?.roots ?? [];
  const diagnostics = skillsQuery.data?.diagnostics ?? [];
  const bots = assignmentsQuery.data?.bots ?? [];
  const allHostSkillNames = skills
    .filter((skill) => skill.origin.kind === "host")
    .map((skill) => skill.name);

  const handleOpenRoot = async (root: GlobalSkillRootRow) => {
    const outcome = await openLocalPath(root.path);
    if (outcome === "copied") {
      toast(t("bots.paths.copied"), { description: root.path });
    }
  };

  const handleToggleBot = async (
    skillName: string,
    bot: CapabilityAssignmentBot,
    checked: boolean
  ) => {
    const { skills: nextSkills, modeChangedFromAll } =
      computeNextBotSkillsConfig(
        bot.skills,
        skillName,
        checked,
        allHostSkillNames
      );
    setBusyBotId(bot.id);
    try {
      await client.bot.update({ botId: bot.id, skills: nextSkills });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["capability-assignments"] }),
        queryClient.invalidateQueries({ queryKey: ["bots"] }),
        queryClient.invalidateQueries({ queryKey: ["bot-skills", bot.id] }),
      ]);
      if (modeChangedFromAll) {
        toast({
          description: t("capabilities.bots.convertedFromAll", {
            bot: bot.name,
          }),
          type: "info",
        });
      }
    } catch (error) {
      toast({ description: getErrorMessage(error), type: "error" });
    } finally {
      setBusyBotId(null);
    }
  };

  return (
    <CapabilitiesSkillsView
      bots={bots}
      busyBotId={busyBotId}
      diagnostics={diagnostics}
      isFetching={skillsQuery.isFetching}
      isLoading={skillsQuery.isLoading}
      isToggling={toggleGlobalMutation.isPending}
      onOpenRoot={(root) => {
        void handleOpenRoot(root);
      }}
      onRefresh={() => {
        void skillsQuery.refetch();
      }}
      onSearchChange={setSearchQuery}
      onSelectSkill={setSelectedSkillName}
      onSourceFilterChange={setSourceFilter}
      onToggleBot={(skillName, bot, checked) => {
        void handleToggleBot(skillName, bot, checked);
      }}
      onToggleEnabled={(name, enabled) => {
        toggleGlobalMutation.mutate({ name, enabled });
      }}
      roots={roots}
      searchQuery={searchQuery}
      selectedSkillName={selectedSkillName}
      skills={skills}
      sourceFilter={sourceFilter}
    />
  );
}
