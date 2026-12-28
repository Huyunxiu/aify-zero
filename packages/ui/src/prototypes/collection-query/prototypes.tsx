import { Button } from "@workspace/ui/components/button";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { PlusIcon, Settings2Icon } from "@workspace/ui/icons";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { useCollectionCopy } from "./copy";
import { FilterBuilderPopover } from "./filter-builder";
import { FilterChips } from "./filter-chips";
import { FIELDS, ITEMS } from "./fixture";
import type { CollectionItem } from "./fixture";
import {
  appendFilterCondition,
  applyCollectionQuery,
  createEmptyFilterGroup,
  filterGroupConditions,
  removeFilterCondition,
  replaceFilterCondition,
} from "./query";
import type { FilterCondition, FilterGroup, SortRule } from "./query";
import { CollectionResults } from "./results-table";
import { SortControl } from "./sort-control";

type PrototypeVariant = "toolbar" | "inline";

const getItemKey = (item: CollectionItem): string => item.id;

export function CollectionQueryPrototype() {
  const { i18n } = useTranslation();
  const copy = useCollectionCopy();
  const [variant, setVariant] = React.useState<PrototypeVariant>("toolbar");
  const [filters, setFilters] = React.useState<FilterGroup>(() =>
    createEmptyFilterGroup()
  );
  const [sort, setSort] = React.useState<readonly SortRule[]>([]);
  const filterCount = filterGroupConditions(filters).length;
  const hasFilters = filterCount > 0;
  const visibleItems = React.useMemo(
    () => applyCollectionQuery(ITEMS, { filters, sort }, FIELDS, i18n.language),
    [filters, i18n.language, sort]
  );

  const addCondition = (condition: FilterCondition): void => {
    setFilters((previous) => appendFilterCondition(previous, condition));
  };

  const updateCondition = (condition: FilterCondition): void => {
    setFilters((previous) => replaceFilterCondition(previous, condition));
  };

  const removeCondition = (conditionId: string): void => {
    setFilters((previous) => removeFilterCondition(previous, conditionId));
  };

  const clearFilters = (): void => {
    setFilters(createEmptyFilterGroup());
  };

  const filterTrigger = (
    <Button
      aria-label={copy.filterButtonLabel(filterCount)}
      className="shrink-0"
      size="sm"
      type="button"
      variant="outline"
    >
      <Settings2Icon aria-hidden />
      <span>{copy.filter}</span>
      {filterCount > 0 ? (
        <span className="rounded-full bg-secondary px-1.5 text-secondary-foreground text-xs tabular-nums">
          {filterCount}
        </span>
      ) : null}
    </Button>
  );

  const addFilterTrigger = (
    <Button
      className="shrink-0 text-muted-foreground hover:text-foreground"
      size="sm"
      type="button"
      variant="ghost"
    >
      <PlusIcon aria-hidden />
      {copy.addFilter}
    </Button>
  );

  const sortControl = (
    <div className="ml-auto shrink-0">
      <SortControl fields={FIELDS} onChange={setSort} sort={sort} />
    </div>
  );

  return (
    <div className="h-dvh bg-sidebar p-2">
      <main className="flex h-full flex-col overflow-hidden rounded-lg bg-background text-foreground shadow-md">
        <header className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4 pb-3">
          <h1 className="font-semibold text-base">{copy.itemsTitle}</h1>
          <SegmentedControl
            aria-label={copy.variantLabel}
            onValueChange={(next) => {
              if (next === "toolbar" || next === "inline") {
                setVariant(next);
              }
            }}
            size="sm"
            value={variant}
          >
            <SegmentedControlItem value="toolbar">
              {copy.toolbarVariant}
            </SegmentedControlItem>
            <SegmentedControlItem value="inline">
              {copy.inlineVariant}
            </SegmentedControlItem>
          </SegmentedControl>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-3">
            {variant === "toolbar" ? (
              <section className="rounded-lg border border-border bg-card">
                <div className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <FilterBuilderPopover
                    fields={FIELDS}
                    onAdd={addCondition}
                    trigger={filterTrigger}
                  />
                  {sortControl}
                </div>
                {hasFilters ? (
                  <div className="border-t border-border px-3 py-2">
                    <FilterChips
                      fields={FIELDS}
                      filters={filters}
                      onClear={clearFilters}
                      onRemove={removeCondition}
                      onUpdate={updateCondition}
                    />
                  </div>
                ) : null}
              </section>
            ) : (
              <section className="rounded-lg border border-border bg-card">
                <div className="flex items-center gap-2 px-3 py-2">
                  <FilterBuilderPopover
                    fields={FIELDS}
                    onAdd={addCondition}
                    trigger={addFilterTrigger}
                  />
                  <FilterChips
                    className="flex-1"
                    fields={FIELDS}
                    filters={filters}
                    onClear={clearFilters}
                    onRemove={removeCondition}
                    onUpdate={updateCondition}
                  />
                  {sortControl}
                </div>
              </section>
            )}
            <CollectionResults
              fields={FIELDS}
              getItemKey={getItemKey}
              hasFilters={hasFilters}
              items={visibleItems}
              onClearFilters={clearFilters}
              sort={sort}
              total={ITEMS.length}
            />
          </div>
        </div>
      </main>
    </div>
  );
}
