import { Button } from "@workspace/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@workspace/ui/components/tooltip";
import {
  ChevronDownIcon,
  ChevronsUpDownIcon,
  ChevronUpIcon,
} from "@workspace/ui/icons";

import { useCollectionCopy } from "./copy";
import { isFieldSortable } from "./query";
import type { CollectionField, SortRule } from "./query";

const DEFAULT_SORT_VALUE = "__default__";

type SortControlProps<T> = {
  readonly fields: readonly CollectionField<T>[];
  readonly onChange: (sort: readonly SortRule[]) => void;
  readonly sort: readonly SortRule[];
};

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

  const setFirstRule = (rule: SortRule): void => {
    onChange([rule, ...sort.slice(1)]);
  };

  const selectField = (value: string): void => {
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
      <DropdownMenu>
        <DropdownMenuTrigger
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
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-52">
          <DropdownMenuRadioGroup
            onValueChange={selectField}
            value={activeRule?.field.id ?? DEFAULT_SORT_VALUE}
          >
            <DropdownMenuLabel className="font-normal">
              {copy.sortBy}
            </DropdownMenuLabel>
            <DropdownMenuRadioItem closeOnSelect value={DEFAULT_SORT_VALUE}>
              {copy.sortDefault}
            </DropdownMenuRadioItem>
            {sortableFields.map((field) => (
              <DropdownMenuRadioItem
                closeOnSelect
                key={field.id}
                value={field.id}
              >
                {field.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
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
