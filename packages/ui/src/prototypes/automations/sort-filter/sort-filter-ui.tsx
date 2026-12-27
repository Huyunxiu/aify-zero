import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { BotAvatar } from "@workspace/ui/blocks/bot-avatar";
import { RelativeTime } from "@workspace/ui/blocks/relative-time";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@workspace/ui/components/empty";
import { Input } from "@workspace/ui/components/input";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@workspace/ui/components/popover";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Spinner } from "@workspace/ui/components/spinner";
import { Switch } from "@workspace/ui/components/switch";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table";
import {
  CalendarClockIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ChevronsUpDownIcon,
  ClockIcon,
  EllipsisVerticalIcon,
  InfoIcon,
  LayoutGridIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  Settings2Icon,
  Table2Icon,
  TrashIcon,
  XIcon,
} from "@workspace/ui/icons";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { dayLabel, formatClock } from "../prototype-format";
import {
  ReviewBadge,
  usePrototypeCopy,
  useSchedule,
} from "../prototype-shared";
import { useSortFilterCopy } from "./sort-filter-copy";
import { automationStatus, NO_PROJECT_FILTER } from "./sort-filter-data";
import type {
  AutomationFacets,
  SortFilterAutomation,
  SortFilterModel,
} from "./sort-filter-data";
import { SORT_FIELDS } from "./sort-filter-state";
import type {
  AutomationFilters,
  AutomationSort,
  SortField,
  SortFilterActions,
} from "./sort-filter-state";

export type SortFilterLayout = "cards" | "table";

export type ActiveFilterChip = {
  readonly key: string;
  readonly label: string;
  readonly onRemove: () => void;
};

const avatarBotId = (name: string): string =>
  name === "Aify"
    ? DEFAULT_BOT_ID
    : `bot-${name.toLowerCase().replace(/\s+/gu, "-")}`;

function FilterOptionRow({
  checked,
  count,
  label,
  onChange,
  showCounts,
}: {
  readonly checked: boolean;
  readonly count: number;
  readonly label: string;
  readonly onChange: (checked: boolean) => void;
  readonly showCounts: boolean;
}) {
  return (
    <li>
      <label className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-sm transition-colors duration-150 ease-out hover:bg-accent">
        <Checkbox
          checked={checked}
          onCheckedChange={(next) => {
            onChange(next === true);
          }}
        />
        <span className="min-w-0 flex-1 truncate" title={label}>
          {label}
        </span>
        {showCounts ? (
          <span className="text-muted-foreground text-xs tabular-nums">
            {count}
          </span>
        ) : null}
      </label>
    </li>
  );
}

function FilterGroup({
  children,
  title,
}: {
  readonly children: React.ReactNode;
  readonly title: string;
}) {
  return (
    <section aria-label={title}>
      <h3 className="mb-1 px-1.5 font-medium text-muted-foreground text-xs">
        {title}
      </h3>
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

export function FilterPanel({
  actions,
  facets,
  filters,
  showCounts = false,
}: {
  readonly actions: SortFilterActions;
  readonly facets: AutomationFacets;
  readonly filters: AutomationFilters;
  readonly showCounts?: boolean;
}) {
  const copy = useSortFilterCopy();
  const { t } = useTranslation();

  return (
    <div className="flex flex-col gap-5">
      <FilterGroup title={copy.groupStatus}>
        {facets.statuses.map((status) => (
          <FilterOptionRow
            checked={filters.statuses.includes(status.value)}
            count={status.count}
            key={status.value}
            label={copy.statusLabels[status.value]}
            onChange={() => {
              actions.toggleStatus(status.value);
            }}
            showCounts={showCounts}
          />
        ))}
      </FilterGroup>

      <FilterGroup title={copy.groupReview}>
        <FilterOptionRow
          checked={filters.reviewOnly}
          count={facets.reviewCount}
          label={copy.needsReview}
          onChange={actions.setReviewOnly}
          showCounts={showCounts}
        />
      </FilterGroup>

      <FilterGroup title={copy.groupBot}>
        {facets.bots.map((bot) => (
          <FilterOptionRow
            checked={filters.bots.includes(bot.value)}
            count={bot.count}
            key={bot.value}
            label={bot.value}
            onChange={() => {
              actions.toggleBot(bot.value);
            }}
            showCounts={showCounts}
          />
        ))}
      </FilterGroup>

      <FilterGroup title={copy.groupProject}>
        {facets.projects.map((project) => {
          const label =
            project.value === NO_PROJECT_FILTER
              ? t("automations.noProject")
              : project.value;

          return (
            <FilterOptionRow
              checked={filters.projects.includes(project.value)}
              count={project.count}
              key={project.value}
              label={label}
              onChange={() => {
                actions.toggleProject(project.value);
              }}
              showCounts={showCounts}
            />
          );
        })}
      </FilterGroup>
    </div>
  );
}

export function FilterPopoverButton({
  actions,
  activeFilterCount,
  className,
  facets,
  filters,
}: {
  readonly actions: SortFilterActions;
  readonly activeFilterCount: number;
  readonly className?: string;
  readonly facets: AutomationFacets;
  readonly filters: AutomationFilters;
}) {
  const copy = useSortFilterCopy();
  const { t } = useTranslation();

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            aria-label={copy.filterButtonLabel(activeFilterCount)}
            className={cn("h-8", className)}
            size="sm"
            type="button"
            variant="outline"
          />
        }
      >
        <Settings2Icon aria-hidden />
        <span>{copy.filters}</span>
        {activeFilterCount > 0 ? (
          <span className="rounded-full bg-secondary px-1.5 text-secondary-foreground text-xs tabular-nums">
            {activeFilterCount}
          </span>
        ) : null}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0" sideOffset={6}>
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
          <PopoverTitle className="font-medium text-sm">
            {copy.filters}
          </PopoverTitle>
          {activeFilterCount > 0 ? (
            <Button
              className="h-6 px-2 text-muted-foreground text-xs"
              onClick={actions.clearFilters}
              size="xs"
              type="button"
              variant="ghost"
            >
              {t("automations.clearFilters")}
            </Button>
          ) : null}
        </div>
        <div className="scroll-fade-y max-h-[min(34rem,70vh)] overflow-y-auto p-2">
          <FilterPanel actions={actions} facets={facets} filters={filters} />
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function SearchInput({
  className,
  onChange,
  value,
}: {
  readonly className?: string;
  readonly onChange: (value: string) => void;
  readonly value: string;
}) {
  const { t } = useTranslation();

  return (
    <div className={cn("relative", className)}>
      <SearchIcon
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        aria-label={t("automations.search")}
        className="h-8 pl-8 text-sm"
        onChange={(event) => {
          onChange(event.target.value);
        }}
        placeholder={t("automations.search")}
        value={value}
      />
    </div>
  );
}

export function SortMenu({
  actions,
  className,
  sort,
}: {
  readonly actions: SortFilterActions;
  readonly className?: string;
  readonly sort: AutomationSort;
}) {
  const copy = useSortFilterCopy();
  const fieldLabel = copy.sortLabels[sort.field];
  const directionLabel =
    sort.direction === "asc" ? copy.ascending : copy.descending;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={copy.sortButtonLabel(fieldLabel, directionLabel)}
            className={cn("h-8", className)}
            size="sm"
            type="button"
            variant="outline"
          />
        }
      >
        <ChevronsUpDownIcon aria-hidden />
        <span>{fieldLabel}</span>
        {sort.direction === "asc" ? (
          <ChevronUpIcon
            aria-hidden
            className="size-3.5 text-muted-foreground"
          />
        ) : (
          <ChevronDownIcon
            aria-hidden
            className="size-3.5 text-muted-foreground"
          />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-52">
        <DropdownMenuRadioGroup
          onValueChange={(value) => {
            const field = SORT_FIELDS.find((item) => item === value);

            if (field !== undefined) {
              actions.setSortField(field);
            }
          }}
          value={sort.field}
        >
          <DropdownMenuLabel className="font-normal">
            {copy.sortBy}
          </DropdownMenuLabel>
          {SORT_FIELDS.map((field) => (
            <DropdownMenuRadioItem closeOnSelect key={field} value={field}>
              {copy.sortLabels[field]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          onValueChange={(value) => {
            if (value === "asc" || value === "desc") {
              actions.setSortDirection(value);
            }
          }}
          value={sort.direction}
        >
          <DropdownMenuLabel className="font-normal">
            {copy.sortOrder}
          </DropdownMenuLabel>
          <DropdownMenuRadioItem closeOnSelect value="asc">
            {copy.ascending}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem closeOnSelect value="desc">
            {copy.descending}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function SortSelect({
  actions,
  sort,
}: {
  readonly actions: SortFilterActions;
  readonly sort: AutomationSort;
}) {
  const copy = useSortFilterCopy();

  return (
    <Select
      onValueChange={(value) => {
        const field = SORT_FIELDS.find((item) => item === value);

        if (field !== undefined) {
          actions.setSortField(field);
        }
      }}
      value={sort.field}
    >
      <SelectTrigger aria-label={copy.sortBy} className="h-8 w-36">
        <ChevronsUpDownIcon
          aria-hidden
          className="size-4 text-muted-foreground"
        />
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger>
        {SORT_FIELDS.map((field) => (
          <SelectItem key={field} value={field}>
            {copy.sortLabels[field]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function SortDirectionButton({
  actions,
  sort,
}: {
  readonly actions: SortFilterActions;
  readonly sort: AutomationSort;
}) {
  const copy = useSortFilterCopy();
  const directionLabel =
    sort.direction === "asc" ? copy.ascending : copy.descending;
  const label = copy.sortDirectionLabel(directionLabel);

  return (
    <Button
      aria-label={label}
      className="h-8 w-8"
      onClick={actions.toggleSortDirection}
      size="icon"
      title={label}
      type="button"
      variant="outline"
    >
      {sort.direction === "asc" ? (
        <ChevronUpIcon aria-hidden />
      ) : (
        <ChevronDownIcon aria-hidden />
      )}
    </Button>
  );
}

export function LayoutToggle({
  className,
  layout,
  onLayoutChange,
}: {
  readonly className?: string;
  readonly layout: SortFilterLayout;
  readonly onLayoutChange: (layout: SortFilterLayout) => void;
}) {
  const { t } = useTranslation();

  return (
    <SegmentedControl
      className={className}
      onValueChange={(next) => {
        if (next === "cards" || next === "table") {
          onLayoutChange(next);
        }
      }}
      value={layout}
    >
      <SegmentedControlItem
        aria-label={t("automations.gridView")}
        className="h-7 sm:h-7"
        title={t("automations.gridView")}
        value="cards"
      >
        <LayoutGridIcon aria-hidden className="size-4" />
      </SegmentedControlItem>
      <SegmentedControlItem
        aria-label={t("automations.tableView")}
        className="h-7 sm:h-7"
        title={t("automations.tableView")}
        value="table"
      >
        <Table2Icon aria-hidden className="size-4" />
      </SegmentedControlItem>
    </SegmentedControl>
  );
}

export function useActiveFilterChips(
  filters: AutomationFilters,
  actions: SortFilterActions
): readonly ActiveFilterChip[] {
  const copy = useSortFilterCopy();
  const { t } = useTranslation();
  const chips: ActiveFilterChip[] = [];

  for (const status of filters.statuses) {
    chips.push({
      key: `status:${status}`,
      label: copy.statusChip(copy.statusLabels[status]),
      onRemove: () => {
        actions.toggleStatus(status);
      },
    });
  }

  if (filters.reviewOnly) {
    chips.push({
      key: "review",
      label: copy.needsReview,
      onRemove: () => {
        actions.setReviewOnly(false);
      },
    });
  }

  for (const bot of filters.bots) {
    chips.push({
      key: `bot:${bot}`,
      label: copy.botChip(bot),
      onRemove: () => {
        actions.toggleBot(bot);
      },
    });
  }

  for (const project of filters.projects) {
    chips.push({
      key: `project:${project}`,
      label: copy.projectChip(
        project === NO_PROJECT_FILTER ? t("automations.noProject") : project
      ),
      onRemove: () => {
        actions.toggleProject(project);
      },
    });
  }

  return chips;
}

export function ResultSummary({
  canClear,
  chips,
  className,
  onClear,
  shown,
  sortNode,
  total,
}: {
  readonly canClear: boolean;
  readonly chips: readonly ActiveFilterChip[];
  readonly className?: string;
  readonly onClear: () => void;
  readonly shown: number;
  readonly sortNode: React.ReactNode;
  readonly total: number;
}) {
  const copy = useSortFilterCopy();
  const { t } = useTranslation();
  const showClear = canClear && shown > 0;

  return (
    <div
      className={cn(
        "flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2 py-2",
        className
      )}
    >
      <output className="text-muted-foreground text-xs tabular-nums">
        {copy.resultCount(shown, total)}
      </output>
      {sortNode}
      {chips.length > 0 || showClear ? (
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {chips.map((chip) => (
            <Button
              aria-label={copy.removeFilter(chip.label)}
              className="h-6 max-w-56 rounded-full border border-border bg-muted/60 px-2 font-normal text-xs hover:bg-accent"
              key={chip.key}
              onClick={chip.onRemove}
              size="xs"
              type="button"
              variant="ghost"
            >
              <span className="truncate">{chip.label}</span>
              <XIcon aria-hidden className="size-3 text-muted-foreground" />
            </Button>
          ))}
          {showClear ? (
            <Button
              className="h-6 px-2 text-muted-foreground text-xs"
              onClick={onClear}
              size="xs"
              type="button"
              variant="ghost"
            >
              {t("automations.clearFilters")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function AutomationControls({
  automation,
  model,
  running,
}: {
  readonly automation: SortFilterAutomation;
  readonly model: SortFilterModel;
  readonly running: boolean;
}) {
  const { t } = useTranslation();

  return (
    <div
      className="relative z-10 flex shrink-0 items-center gap-1"
      data-automation-controls=""
    >
      <Switch
        aria-label={t("automations.enabled")}
        checked={automation.enabled}
        onCheckedChange={(enabled) => {
          model.onToggle(automation.id, enabled);
        }}
      />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={t("automations.actions")}
              size="icon-sm"
              type="button"
              variant="ghost"
            />
          }
        >
          <EllipsisVerticalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-44">
          <DropdownMenuItem
            disabled={running}
            onClick={() => {
              model.onRunNow(automation);
            }}
          >
            <PlayIcon />
            {t("automations.runNow")}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              model.onEdit(automation);
            }}
          >
            <PencilIcon />
            {t("automations.edit")}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              model.onDelete(automation);
            }}
            variant="destructive"
          >
            <TrashIcon />
            {t("automations.delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function nextRunLabel({
  copy,
  language,
  now,
  prototypeCopy,
  status,
  dueAt,
}: {
  readonly copy: ReturnType<typeof useSortFilterCopy>;
  readonly dueAt: number;
  readonly language: string;
  readonly now: number;
  readonly prototypeCopy: ReturnType<typeof usePrototypeCopy>;
  readonly status: ReturnType<typeof automationStatus>;
}) {
  if (status !== "enabled") {
    return copy.statusLabels[status];
  }

  return `${dayLabel(dueAt, now, language, prototypeCopy)} ${formatClock(
    dueAt,
    language
  )}`;
}

function AutomationCard({
  automation,
  model,
  now,
}: {
  readonly automation: SortFilterAutomation;
  readonly model: SortFilterModel;
  readonly now: number;
}) {
  const { t, i18n } = useTranslation();
  const copy = useSortFilterCopy();
  const prototypeCopy = usePrototypeCopy();
  const schedule = useSchedule(automation.recurrence);
  const status = automationStatus(automation, now);
  const running = model.runningIds.has(automation.id);
  const nextRun = nextRunLabel({
    copy,
    dueAt: automation.dueAt,
    language: i18n.language,
    now,
    prototypeCopy,
    status,
  });
  const scheduleText = `${schedule.rule} → ${nextRun}`;

  return (
    <article className="relative flex h-full flex-col rounded-xl border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="min-w-0 flex-1 break-words font-medium text-sm">
          {automation.name}
        </h2>
        <AutomationControls
          automation={automation}
          model={model}
          running={running}
        />
      </div>

      {running || automation.waitReview > 0 ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          {running ? (
            <span className="inline-flex items-center gap-1 text-muted-foreground text-xs">
              <Spinner aria-hidden className="size-3" />
              {copy.running}
            </span>
          ) : null}
          <ReviewBadge count={automation.waitReview} />
        </div>
      ) : null}

      <p className="mt-1 line-clamp-2 break-words text-muted-foreground text-xs leading-5">
        {automation.prompt}
      </p>

      <div className="mt-auto flex flex-col gap-1.5 pt-4 text-xs">
        <div className="flex items-center gap-1.5 text-muted-foreground">
          {status === "enabled" ? (
            <CalendarClockIcon aria-hidden className="size-3.5 shrink-0" />
          ) : (
            <PauseIcon aria-hidden className="size-3.5 shrink-0" />
          )}
          <span className="min-w-0 truncate" title={scheduleText}>
            {schedule.rule}
            <span aria-hidden className="mx-1 text-muted-foreground/50">
              →
            </span>
            {nextRun}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <BotAvatar
            botId={avatarBotId(automation.botName)}
            name={automation.botName}
            size="xs"
          />
          <span className="min-w-0 truncate text-muted-foreground">
            {automation.botName}
            <span className="text-muted-foreground/60">
              {" · "}
              {automation.projectName ?? t("automations.noProject")}
            </span>
          </span>
        </div>

        <div className="flex items-center gap-1.5 text-muted-foreground">
          <ClockIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">
            <RelativeTime
              at={new Date(automation.lastActivity)}
              className="text-muted-foreground"
            />
            <span className="text-muted-foreground/60">
              {" · "}
              {t("automations.sessionCount", {
                count: automation.sessionCount,
              })}
            </span>
          </span>
        </div>
      </div>
    </article>
  );
}

function AutomationTableRow({
  automation,
  model,
  now,
}: {
  readonly automation: SortFilterAutomation;
  readonly model: SortFilterModel;
  readonly now: number;
}) {
  const { t, i18n } = useTranslation();
  const copy = useSortFilterCopy();
  const prototypeCopy = usePrototypeCopy();
  const schedule = useSchedule(automation.recurrence);
  const status = automationStatus(automation, now);
  const running = model.runningIds.has(automation.id);
  const nextRun = nextRunLabel({
    copy,
    dueAt: automation.dueAt,
    language: i18n.language,
    now,
    prototypeCopy,
    status,
  });
  const scheduleText = `${schedule.rule} → ${nextRun}`;

  return (
    <TableRow id={`automation-row-${automation.id}`}>
      <TableHead
        className="h-auto min-w-56 whitespace-normal py-2.5 font-normal text-foreground"
        scope="row"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-sm">{automation.name}</span>
          {running ? (
            <span className="inline-flex items-center gap-1 text-muted-foreground text-xs">
              <Spinner aria-hidden className="size-3" />
              {copy.running}
            </span>
          ) : null}
          <ReviewBadge count={automation.waitReview} />
        </div>
        <p className="mt-0.5 line-clamp-2 max-w-md break-words text-muted-foreground text-xs font-normal leading-5">
          {automation.prompt}
        </p>
      </TableHead>
      <TableCell
        className="hidden py-2.5 text-muted-foreground text-xs @min-[1020px]:table-cell"
        title={scheduleText}
      >
        {schedule.rule}
      </TableCell>
      <TableCell className="hidden py-2.5 @min-[520px]:table-cell">
        <span className="flex items-center gap-1.5 text-muted-foreground text-xs">
          <BotAvatar
            botId={avatarBotId(automation.botName)}
            name={automation.botName}
            size="xs"
          />
          <span className="truncate">{automation.botName}</span>
        </span>
      </TableCell>
      <TableCell className="hidden py-2.5 text-muted-foreground text-xs @min-[820px]:table-cell">
        {automation.projectName ?? t("automations.noProject")}
      </TableCell>
      <TableCell className="hidden py-2.5 text-right text-muted-foreground text-xs tabular-nums @min-[520px]:table-cell">
        {automation.sessionCount}
      </TableCell>
      <TableCell className="hidden py-2.5 text-muted-foreground text-xs @min-[1020px]:table-cell">
        <RelativeTime
          at={new Date(automation.lastActivity)}
          className="text-muted-foreground"
        />
      </TableCell>
      <TableCell className="hidden py-2.5 text-muted-foreground text-xs @min-[620px]:table-cell">
        {nextRun}
      </TableCell>
      <TableCell className="py-2.5">
        <div className="flex justify-end">
          <AutomationControls
            automation={automation}
            model={model}
            running={running}
          />
        </div>
      </TableCell>
    </TableRow>
  );
}

function ariaSortFor(
  sort: AutomationSort,
  field: SortField
): "ascending" | "descending" | undefined {
  if (sort.field !== field) {
    return undefined;
  }

  return sort.direction === "asc" ? "ascending" : "descending";
}

function AutomationTable({
  automations,
  model,
  now,
  sort,
}: {
  readonly automations: readonly SortFilterAutomation[];
  readonly model: SortFilterModel;
  readonly now: number;
  readonly sort: AutomationSort;
}) {
  const { t } = useTranslation();
  const copy = useSortFilterCopy();
  const directionLabel =
    sort.direction === "asc" ? copy.ascending : copy.descending;

  return (
    <div className="@container">
      <Table
        className="text-left [&_td]:border-r-0 [&_th]:border-r-0"
        containerClassName="rounded-xl bg-card"
      >
        <TableCaption className="sr-only">
          {copy.tableCaption(copy.sortLabels[sort.field], directionLabel)}
        </TableCaption>
        <TableHeader className="[&_tr]:bg-card [&_tr:hover]:bg-card">
          <TableRow>
            <TableHead
              aria-sort={ariaSortFor(sort, "name")}
              className="h-10"
              scope="col"
            >
              {t("automations.columnName")}
            </TableHead>
            <TableHead
              className="hidden h-10 @min-[1020px]:table-cell"
              scope="col"
            >
              {t("automations.columnSchedule")}
            </TableHead>
            <TableHead
              className="hidden h-10 @min-[520px]:table-cell"
              scope="col"
            >
              {t("automations.columnBot")}
            </TableHead>
            <TableHead
              className="hidden h-10 @min-[820px]:table-cell"
              scope="col"
            >
              {t("automations.columnProject")}
            </TableHead>
            <TableHead
              aria-sort={ariaSortFor(sort, "runs")}
              className="hidden h-10 text-right @min-[520px]:table-cell"
              scope="col"
            >
              {t("automations.columnRuns")}
            </TableHead>
            <TableHead
              aria-sort={ariaSortFor(sort, "lastRun")}
              className="hidden h-10 @min-[1020px]:table-cell"
              scope="col"
            >
              {copy.lastRun}
            </TableHead>
            <TableHead
              aria-sort={ariaSortFor(sort, "nextRun")}
              className="hidden h-10 @min-[620px]:table-cell"
              scope="col"
            >
              {t("automations.columnNext")}
            </TableHead>
            <TableHead className="h-10" scope="col">
              <span className="sr-only">{t("automations.actions")}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {automations.map((automation) => (
            <AutomationTableRow
              automation={automation}
              key={automation.id}
              model={model}
              now={now}
            />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function AutomationResults({
  automations,
  cardGridClassName,
  layout,
  model,
  now,
  onClearFilters,
  sort,
}: {
  readonly automations: readonly SortFilterAutomation[];
  readonly cardGridClassName?: string;
  readonly layout: SortFilterLayout;
  readonly model: SortFilterModel;
  readonly now: number;
  readonly onClearFilters: () => void;
  readonly sort: AutomationSort;
}) {
  const { t } = useTranslation();

  if (automations.length === 0) {
    return (
      <Empty className="border-0 py-16">
        <EmptyHeader>
          <EmptyTitle>{t("automations.noMatches")}</EmptyTitle>
        </EmptyHeader>
        <EmptyContent>
          <Button
            onClick={onClearFilters}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("automations.clearFilters")}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  if (layout === "cards") {
    return (
      <ul
        className={cn(
          "grid gap-3",
          cardGridClassName ?? "grid-cols-1 sm:grid-cols-2 xl:grid-cols-4"
        )}
      >
        {automations.map((automation) => (
          <li className="min-w-0" key={automation.id}>
            <AutomationCard automation={automation} model={model} now={now} />
          </li>
        ))}
      </ul>
    );
  }

  return (
    <AutomationTable
      automations={automations}
      model={model}
      now={now}
      sort={sort}
    />
  );
}

export function SortFilterPageShell({
  children,
  onCreate,
  onShowReview,
  showReview,
  waitingRuns,
}: {
  readonly children: React.ReactNode;
  readonly onCreate: () => void;
  readonly onShowReview: () => void;
  readonly showReview: boolean;
  readonly waitingRuns: number;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="scroll-fade h-full min-h-0 overflow-y-auto">
        <header className="flex flex-col px-4 pt-4 pb-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
          <h1 className="font-semibold text-base">{t("automations.title")}</h1>
          <div className="mt-3 ml-auto flex shrink-0 items-center gap-2 sm:mt-0">
            <Button onClick={onCreate} size="sm" type="button">
              <PlusIcon />
              {t("automations.newAutomation")}
            </Button>
          </div>
        </header>

        <div className="mx-auto flex w-full max-w-6xl flex-col px-[clamp(0.75rem,3vw,2.5rem)] pt-5 pb-24">
          {waitingRuns > 0 ? (
            <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-info/20 bg-info/10 px-4 py-3 text-info">
              <InfoIcon aria-hidden className="size-4 shrink-0" />
              <p className="min-w-0 flex-1 text-sm">
                {t("automations.badgeWaitReview", { count: waitingRuns })}
              </p>
              {showReview ? (
                <Button
                  className="text-info hover:bg-info/10 hover:text-info"
                  onClick={onShowReview}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  {t("automations.show")}
                </Button>
              ) : null}
            </div>
          ) : null}
          {children}
        </div>
      </div>
    </div>
  );
}
