import * as React from "react";

import { useSortFilterCopy } from "./sort-filter-copy";
import type { SortFilterModel } from "./sort-filter-data";
import { useSortFilterState } from "./sort-filter-state";
import {
  AutomationResults,
  FilterPanel,
  FilterPopoverButton,
  LayoutToggle,
  ResultSummary,
  SearchInput,
  SortDirectionButton,
  SortFilterPageShell,
  SortSelect,
  useActiveFilterChips,
} from "./sort-filter-ui";
import type { SortFilterLayout } from "./sort-filter-ui";

export function FacetsVariant({
  model,
  now,
}: {
  readonly model: SortFilterModel;
  readonly now: number;
}) {
  const copy = useSortFilterCopy();
  const [layout, setLayout] = React.useState<SortFilterLayout>("table");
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

  return (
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
        <div className="xl:hidden">
          <FilterPopoverButton
            actions={actions}
            activeFilterCount={activeFilterCount}
            facets={facets}
            filters={filters}
          />
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <SortSelect actions={actions} sort={sort} />
          <SortDirectionButton actions={actions} sort={sort} />
          <LayoutToggle layout={layout} onLayoutChange={setLayout} />
        </div>
      </div>

      <div className="flex items-start gap-6">
        <aside className="hidden w-56 shrink-0 xl:block">
          <div className="sticky top-4 rounded-xl border border-border bg-card p-4">
            <h2 className="mb-4 font-medium text-sm">{copy.filters}</h2>
            <FilterPanel
              actions={actions}
              facets={facets}
              filters={filters}
              showCounts
            />
          </div>
        </aside>

        <div className="min-w-0 flex-1">
          <ResultSummary
            canClear={hasActiveFilters}
            chips={chips}
            onClear={actions.clearFilters}
            shown={visibleItems.length}
            sortNode={
              <span className="text-muted-foreground text-xs">
                {copy.sortedBy(copy.sortLabels[sort.field], directionLabel)}
              </span>
            }
            total={model.automations.length}
          />

          <AutomationResults
            automations={visibleItems}
            cardGridClassName="grid-cols-1 sm:grid-cols-2 2xl:grid-cols-3"
            layout={layout}
            model={model}
            now={now}
            onClearFilters={actions.clearFilters}
            sort={sort}
          />
        </div>
      </div>
    </SortFilterPageShell>
  );
}
