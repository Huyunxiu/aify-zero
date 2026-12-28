import { Radio, RadioGroup } from "@ui-sdk/react/radio";
import { Button } from "@workspace/ui/components/button";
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
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@workspace/ui/components/tooltip";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ChevronsUpDownIcon,
  ListIcon,
} from "@workspace/ui/icons";
import type { IconComponent } from "@workspace/ui/icons";
import * as React from "react";

import { useCollectionCopy } from "./copy";
import { isFieldSortable } from "./query";
import type { CollectionField, SortRule } from "./query";

const DEFAULT_SORT_VALUE = "__default__";

type SortControlProps<T> = {
  readonly fields: readonly CollectionField<T>[];
  readonly onChange: (sort: readonly SortRule[]) => void;
  readonly sort: readonly SortRule[];
};

type SortChoiceProps = {
  readonly active: boolean;
  readonly icon: IconComponent;
  readonly label: string;
  readonly value: string;
};

function SortChoice({ active, icon: Icon, label, value }: SortChoiceProps) {
  const labelId = React.useId();

  return (
    <label
      className="flex min-h-8 cursor-default items-center gap-2 rounded-md px-2 text-sm select-none hover:bg-accent has-[button:focus-visible]:outline-1 has-[button:focus-visible]:outline-primary data-checked:bg-accent"
      data-checked={active || undefined}
    >
      <Radio aria-labelledby={labelId} className="sr-only" value={value} />
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate" id={labelId}>
        {label}
      </span>
      {active ? (
        <CheckIcon aria-hidden className="size-3.5 text-muted-foreground" />
      ) : null}
    </label>
  );
}

export function SortControl<T>({
  fields,
  onChange,
  sort,
}: SortControlProps<T>) {
  const copy = useCollectionCopy();
  const [active] = sort;
  const activeField =
    active === undefined
      ? undefined
      : fields.find((field) => field.id === active.fieldId);
  const activeRule =
    active !== undefined &&
    activeField !== undefined &&
    isFieldSortable(activeField)
      ? { direction: active.direction, field: activeField }
      : null;
  const sortableFields = fields.filter(isFieldSortable);
  const titleId = React.useId();

  const setFirstRule = (rule: SortRule): void => {
    onChange([rule, ...sort.slice(1)]);
  };

  const selectField = (value: string | null): void => {
    if (value === null) {
      return;
    }

    if (value === DEFAULT_SORT_VALUE) {
      onChange([]);
      return;
    }

    const field = fields.find((candidate) => candidate.id === value);
    if (field === undefined || !isFieldSortable(field)) {
      return;
    }

    setFirstRule({
      direction: activeRule?.direction ?? "asc",
      fieldId: field.id,
    });
  };

  const selectDirection = (direction: string | null): void => {
    if (activeRule === null || (direction !== "asc" && direction !== "desc")) {
      return;
    }

    setFirstRule({
      direction,
      fieldId: activeRule.field.id,
    });
  };

  const toggleDirection = (): void => {
    if (activeRule === null) {
      return;
    }

    setFirstRule({
      direction: activeRule.direction === "asc" ? "desc" : "asc",
      fieldId: activeRule.field.id,
    });
  };

  const currentDirectionLabel =
    activeRule?.direction === "desc" ? copy.descending : copy.ascending;
  const nextDirectionLabel =
    activeRule?.direction === "desc" ? copy.ascending : copy.descending;

  return (
    <div className="flex items-center gap-1">
      <Popover>
        <PopoverTrigger
          render={
            <Button
              className="shrink-0"
              size="sm"
              type="button"
              variant="outline"
            />
          }
        >
          <ChevronsUpDownIcon aria-hidden className="text-muted-foreground" />
          <span>{copy.sortFieldLabel(activeRule?.field.label ?? null)}</span>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 gap-0 p-0" sideOffset={6}>
          <PopoverTitle
            className="px-3 pt-3 pb-1.5 font-medium text-muted-foreground text-xs uppercase tracking-wide"
            id={titleId}
          >
            {copy.sortBy}
          </PopoverTitle>
          <div className="px-1.5 pb-1.5">
            <RadioGroup
              aria-labelledby={titleId}
              className="grid gap-0.5"
              onValueChange={selectField}
              value={activeRule?.field.id ?? DEFAULT_SORT_VALUE}
            >
              <SortChoice
                active={activeRule === null}
                icon={ListIcon}
                label={copy.sortDefault}
                value={DEFAULT_SORT_VALUE}
              />
              {sortableFields.map((field) => (
                <SortChoice
                  active={activeRule?.field.id === field.id}
                  icon={field.icon ?? ListIcon}
                  key={field.id}
                  label={field.label}
                  value={field.id}
                />
              ))}
            </RadioGroup>
          </div>
          <div className="border-t border-border p-1.5">
            <SegmentedControl
              aria-label={copy.sortOrder}
              className="w-full"
              disabled={activeRule === null}
              onValueChange={selectDirection}
              size="sm"
              value={activeRule?.direction ?? null}
            >
              <SegmentedControlItem className="flex-1" value="asc">
                <ChevronUpIcon aria-hidden />
                {copy.ascending}
              </SegmentedControlItem>
              <SegmentedControlItem className="flex-1" value="desc">
                <ChevronDownIcon aria-hidden />
                {copy.descending}
              </SegmentedControlItem>
            </SegmentedControl>
          </div>
        </PopoverContent>
      </Popover>
      {activeRule === null ? null : (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                aria-label={copy.sortDirectionLabel(
                  currentDirectionLabel,
                  nextDirectionLabel
                )}
                onClick={toggleDirection}
                size="icon-sm"
                type="button"
                variant="outline"
              />
            }
          >
            {activeRule.direction === "asc" ? (
              <ChevronUpIcon aria-hidden />
            ) : (
              <ChevronDownIcon aria-hidden />
            )}
          </TooltipTrigger>
          <TooltipContent side="bottom">{currentDirectionLabel}</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}
