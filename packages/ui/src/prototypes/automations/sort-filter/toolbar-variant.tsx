import * as React from "react";

import { useSortFilterCopy } from "./sort-filter-copy";
import type { SortFilterModel } from "./sort-filter-data";
import { useSortFilterState } from "./sort-filter-state";
import {
  AutomationResults,
  FilterPopoverButton,
  LayoutToggle,
  ResultSummary,
  SearchInput,
  SortFilterPageShell,
  SortMenu,
  useActiveFilterChips,
} from "./sort-filter-ui";
import type { SortFilterLayout } from "./sort-filter-ui";

export function ToolbarVariant({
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
        <FilterPopoverButton
          actions={actions}
          activeFilterCount={activeFilterCount}
          facets={facets}
          filters={filters}
        />
        <SortMenu actions={actions} sort={sort} />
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
          <span className="text-muted-foreground text-xs">
            {copy.sortedBy(copy.sortLabels[sort.field], directionLabel)}
          </span>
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
  );
}
