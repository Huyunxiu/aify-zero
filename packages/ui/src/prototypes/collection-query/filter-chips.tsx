import { Button } from "@workspace/ui/components/button";
import { PencilIcon, XIcon } from "@workspace/ui/icons";
import { cn } from "@workspace/ui/lib/utils";

import { useCollectionCopy } from "./copy";
import { FilterBuilderPopover } from "./filter-builder";
import { formatCondition } from "./format";
import { filterGroupConditions } from "./query";
import type { CollectionField, FilterCondition, FilterGroup } from "./query";

type FilterChipsProps<T> = {
  readonly className?: string;
  readonly fields: readonly CollectionField<T>[];
  readonly filters: FilterGroup;
  readonly onClear: () => void;
  readonly onRemove: (conditionId: string) => void;
  readonly onUpdate: (condition: FilterCondition) => void;
};

export function FilterChips<T>({
  className,
  fields,
  filters,
  onClear,
  onRemove,
  onUpdate,
}: FilterChipsProps<T>) {
  const copy = useCollectionCopy();
  const conditions = filterGroupConditions(filters);

  if (conditions.length === 0) {
    return null;
  }

  return (
    <div
      className={cn("flex min-w-0 flex-wrap items-center gap-1.5", className)}
    >
      {conditions.map((condition) => {
        const description = formatCondition(condition, fields, copy);
        const editLabel = copy.editFilterLabel(description);
        const removeLabel = copy.removeFilterLabel(description);

        return (
          <div
            className="inline-flex max-w-80 min-w-0 items-center rounded-full border border-border bg-background"
            key={condition.id}
          >
            <FilterBuilderPopover
              condition={condition}
              fields={fields}
              onUpdate={onUpdate}
              trigger={
                <Button
                  aria-label={editLabel}
                  className="min-w-0 rounded-full border-0 bg-transparent pr-1 pl-2.5 font-normal text-xs hover:bg-accent"
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  <PencilIcon
                    aria-hidden
                    className="size-3 text-muted-foreground"
                  />
                  <span className="truncate">{description}</span>
                </Button>
              }
            />
            <Button
              aria-label={removeLabel}
              className="rounded-full border-0 bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground"
              onClick={() => {
                onRemove(condition.id);
              }}
              size="icon-sm"
              type="button"
              variant="ghost"
            >
              <XIcon aria-hidden className="size-3" />
            </Button>
          </div>
        );
      })}
      <Button
        className="h-6 shrink-0 px-2 text-muted-foreground text-xs"
        onClick={onClear}
        size="xs"
        type="button"
        variant="ghost"
      >
        {copy.clearAll}
      </Button>
    </div>
  );
}
