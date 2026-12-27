import { Button } from "@workspace/ui/components/button";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@workspace/ui/components/command";
import { Kbd } from "@workspace/ui/components/kbd";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  ChevronsUpDownIcon,
  RotateCcwIcon,
  Settings2Icon,
} from "@workspace/ui/icons";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { useSortFilterCopy } from "./sort-filter-copy";
import { NO_PROJECT_FILTER } from "./sort-filter-data";
import type { SortFilterModel } from "./sort-filter-data";
import {
  SORT_DIRECTIONS,
  SORT_FIELDS,
  useSortFilterState,
} from "./sort-filter-state";
import {
  AutomationResults,
  LayoutToggle,
  ResultSummary,
  SearchInput,
  SortFilterPageShell,
  useActiveFilterChips,
} from "./sort-filter-ui";
import type { SortFilterLayout } from "./sort-filter-ui";

function CommandDialogLayer({
  actions,
  facets,
  filters,
  hasActiveFilters,
  onClose,
  open,
  sort,
}: {
  readonly actions: ReturnType<typeof useSortFilterState>["actions"];
  readonly facets: ReturnType<typeof useSortFilterState>["facets"];
  readonly filters: ReturnType<typeof useSortFilterState>["filters"];
  readonly hasActiveFilters: boolean;
  readonly onClose: () => void;
  readonly open: boolean;
  readonly sort: ReturnType<typeof useSortFilterState>["sort"];
}) {
  const { t } = useTranslation();
  const copy = useSortFilterCopy();

  const check = (selected: boolean) => (
    <span className="sr-only">{selected ? copy.selected : ""}</span>
  );

  return (
    <CommandDialog
      className="sm:max-w-md"
      description={copy.paletteDescription}
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
      open={open}
      title={copy.paletteTitle}
    >
      <Command>
        <CommandInput placeholder={copy.paletteSearch} />
        <CommandList className="max-h-80 scroll-fade-y">
          <CommandEmpty>{copy.paletteEmpty}</CommandEmpty>

          <CommandGroup heading={copy.groupStatus}>
            {facets.statuses.map((status) => {
              const selected = filters.statuses.includes(status.value);
              const label = copy.statusLabels[status.value];

              return (
                <CommandItem
                  data-checked={selected ? "true" : "false"}
                  key={status.value}
                  keywords={[copy.groupStatus, label]}
                  onSelect={() => {
                    actions.toggleStatus(status.value);
                  }}
                  value={`status:${status.value}`}
                >
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  {check(selected)}
                </CommandItem>
              );
            })}
          </CommandGroup>

          <CommandGroup heading={copy.groupReview}>
            <CommandItem
              data-checked={filters.reviewOnly ? "true" : "false"}
              keywords={[copy.groupReview, copy.needsReview]}
              onSelect={() => {
                actions.setReviewOnly(!filters.reviewOnly);
              }}
              value="review"
            >
              <span className="min-w-0 flex-1 truncate">
                {copy.needsReview}
              </span>
              {check(filters.reviewOnly)}
            </CommandItem>
          </CommandGroup>

          <CommandGroup heading={copy.groupBot}>
            {facets.bots.map((bot) => {
              const selected = filters.bots.includes(bot.value);

              return (
                <CommandItem
                  data-checked={selected ? "true" : "false"}
                  key={bot.value}
                  keywords={[copy.groupBot, bot.value]}
                  onSelect={() => {
                    actions.toggleBot(bot.value);
                  }}
                  value={`bot:${bot.value}`}
                >
                  <span className="min-w-0 flex-1 truncate">{bot.value}</span>
                  {check(selected)}
                </CommandItem>
              );
            })}
          </CommandGroup>

          <CommandGroup heading={copy.groupProject}>
            {facets.projects.map((project) => {
              const selected = filters.projects.includes(project.value);
              const label =
                project.value === NO_PROJECT_FILTER
                  ? t("automations.noProject")
                  : project.value;

              return (
                <CommandItem
                  data-checked={selected ? "true" : "false"}
                  key={project.value}
                  keywords={[copy.groupProject, label]}
                  onSelect={() => {
                    actions.toggleProject(project.value);
                  }}
                  value={`project:${project.value}`}
                >
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  {check(selected)}
                </CommandItem>
              );
            })}
          </CommandGroup>

          <CommandGroup>
            <CommandItem
              disabled={!hasActiveFilters}
              keywords={["clear", "filters"]}
              onSelect={actions.clearFilters}
              value="clear-filters"
            >
              <RotateCcwIcon aria-hidden />
              <span className="min-w-0 flex-1 truncate">
                {t("automations.clearFilters")}
              </span>
            </CommandItem>
          </CommandGroup>

          <CommandGroup heading={copy.sortBy}>
            {SORT_FIELDS.map((field) => {
              const selected = sort.field === field;

              return (
                <CommandItem
                  data-checked={selected ? "true" : "false"}
                  key={field}
                  keywords={[copy.sortBy, copy.sortLabels[field]]}
                  onSelect={() => {
                    actions.setSortField(field);
                  }}
                  value={`sort:${field}`}
                >
                  <span className="min-w-0 flex-1 truncate">
                    {copy.sortLabels[field]}
                  </span>
                  {check(selected)}
                </CommandItem>
              );
            })}
          </CommandGroup>

          <CommandGroup heading={copy.sortOrder}>
            {SORT_DIRECTIONS.map((direction) => {
              const selected = sort.direction === direction;

              return (
                <CommandItem
                  data-checked={selected ? "true" : "false"}
                  key={direction}
                  keywords={[
                    copy.sortOrder,
                    direction === "asc" ? copy.ascending : copy.descending,
                  ]}
                  onSelect={() => {
                    actions.setSortDirection(direction);
                  }}
                  value={`direction:${direction}`}
                >
                  {direction === "asc" ? (
                    <ChevronUpIcon aria-hidden />
                  ) : (
                    <ChevronDownIcon aria-hidden />
                  )}
                  <span className="min-w-0 flex-1 truncate">
                    {direction === "asc" ? copy.ascending : copy.descending}
                  </span>
                  {check(selected)}
                </CommandItem>
              );
            })}
          </CommandGroup>
        </CommandList>

        <div className="flex justify-end border-t border-border px-2 py-2">
          <Button onClick={onClose} size="xs" type="button" variant="secondary">
            {copy.done}
          </Button>
        </div>
      </Command>
    </CommandDialog>
  );
}

export function CommandVariant({
  model,
  now,
}: {
  readonly model: SortFilterModel;
  readonly now: number;
}) {
  const copy = useSortFilterCopy();
  const [layout, setLayout] = React.useState<SortFilterLayout>("table");
  const [paletteOpen, setPaletteOpen] = React.useState(false);
  const [shortcutLabel] = React.useState(() =>
    typeof navigator !== "undefined" &&
    /mac|iphone|ipad/i.test(navigator.platform)
      ? "⌘K"
      : "Ctrl K"
  );
  const {
    actions,
    activeFilterCount,
    facets,
    filters,
    hasActiveFilters,
    sort,
    visibleItems,
  } = useSortFilterState(model.automations, now);
  const chips = useActiveFilterChips(filters, actions);
  const directionLabel =
    sort.direction === "asc" ? copy.ascending : copy.descending;
  const waitingRuns = model.automations.reduce(
    (total, automation) => total + automation.waitReview,
    0
  );

  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (
        event.repeat ||
        event.altKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== "k"
      ) {
        return;
      }

      event.preventDefault();
      setPaletteOpen(true);
    };

    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  return (
    <>
      <SortFilterPageShell
        onCreate={model.onCreate}
        onShowReview={actions.showReview}
        showReview={!filters.reviewOnly}
        waitingRuns={waitingRuns}
      >
        <div className="flex flex-wrap items-center gap-2 py-2">
          <SearchInput
            className="w-full sm:w-56"
            onChange={actions.setQuery}
            value={filters.query}
          />
          <Button
            className="h-8"
            onClick={() => {
              setPaletteOpen(true);
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            <Settings2Icon aria-hidden />
            <span>{copy.filterAndSort}</span>
            {activeFilterCount > 0 ? (
              <span className="rounded-full bg-secondary px-1.5 text-secondary-foreground text-xs tabular-nums">
                {activeFilterCount}
              </span>
            ) : null}
            <Kbd className="hidden sm:inline-flex">{shortcutLabel}</Kbd>
          </Button>
          <LayoutToggle
            className="ml-auto"
            layout={layout}
            onLayoutChange={setLayout}
          />
        </div>

        <ResultSummary
          canClear={hasActiveFilters}
          chips={chips}
          onClear={actions.clearFilters}
          shown={visibleItems.length}
          sortNode={
            <Button
              className="h-6 px-1.5 text-muted-foreground text-xs"
              onClick={() => {
                setPaletteOpen(true);
              }}
              size="xs"
              type="button"
              variant="ghost"
            >
              <ChevronsUpDownIcon aria-hidden />
              {copy.sortedBy(copy.sortLabels[sort.field], directionLabel)}
            </Button>
          }
          total={model.automations.length}
        />

        <AutomationResults
          automations={visibleItems}
          layout={layout}
          model={model}
          now={now}
          onClearFilters={actions.clearFilters}
          sort={sort}
        />
      </SortFilterPageShell>

      <CommandDialogLayer
        actions={actions}
        facets={facets}
        filters={filters}
        hasActiveFilters={hasActiveFilters}
        onClose={() => {
          setPaletteOpen(false);
        }}
        open={paletteOpen}
        sort={sort}
      />
    </>
  );
}
