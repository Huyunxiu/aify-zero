import { Button } from "@workspace/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@workspace/ui/components/empty";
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
  ChevronDownIcon,
  ChevronUpIcon,
  CircleSlashIcon,
  ListIcon,
} from "@workspace/ui/icons";
import { cn } from "@workspace/ui/lib/utils";

import { useCollectionCopy } from "./copy";
import { fieldValueText } from "./format";
import { isFieldSortable } from "./query";
import type { CollectionField, SortRule } from "./query";

type CollectionResultsProps<T> = {
  readonly fields: readonly CollectionField<T>[];
  readonly getItemKey: (item: T) => string;
  readonly hasFilters: boolean;
  readonly items: readonly T[];
  readonly onClearFilters: () => void;
  readonly sort: readonly SortRule[];
  readonly total: number;
};

const isWrappingField = <T,>(field: CollectionField<T>): boolean =>
  field.type === "text" || field.type === "multi-select";

export function CollectionResults<T>({
  fields,
  getItemKey,
  hasFilters,
  items,
  onClearFilters,
  sort,
  total,
}: CollectionResultsProps<T>) {
  const copy = useCollectionCopy();
  const [activeSort] = sort;
  const activeSortField =
    activeSort === undefined
      ? undefined
      : fields.find((field) => field.id === activeSort.fieldId);
  const sortedField =
    activeSortField !== undefined && isFieldSortable(activeSortField)
      ? activeSortField
      : undefined;

  return (
    <section className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <output
          aria-live="polite"
          className="text-muted-foreground text-xs tabular-nums"
        >
          {copy.itemCount(items.length, total)}
        </output>
      </div>
      {items.length === 0 ? (
        <Empty className="py-12">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              {hasFilters ? (
                <CircleSlashIcon aria-hidden />
              ) : (
                <ListIcon aria-hidden />
              )}
            </EmptyMedia>
            <EmptyTitle>
              {hasFilters ? copy.noMatches : copy.noItems}
            </EmptyTitle>
          </EmptyHeader>
          {hasFilters ? (
            <EmptyContent>
              <Button
                onClick={onClearFilters}
                size="sm"
                type="button"
                variant="outline"
              >
                {copy.clearFilters}
              </Button>
            </EmptyContent>
          ) : null}
        </Empty>
      ) : (
        <Table containerClassName="rounded-none border-0">
          <TableCaption className="sr-only">{copy.itemsTitle}</TableCaption>
          <TableHeader>
            <TableRow>
              {fields.map((field) => {
                const sorted = sortedField?.id === field.id;

                return (
                  <TableHead
                    aria-sort={
                      sorted && activeSort !== undefined
                        ? activeSort.direction === "asc"
                          ? "ascending"
                          : "descending"
                        : undefined
                    }
                    className={cn(
                      isWrappingField(field) && "min-w-56 whitespace-normal"
                    )}
                    key={field.id}
                    scope="col"
                  >
                    <span className="inline-flex items-center gap-1">
                      {field.label}
                      {sorted && activeSort !== undefined ? (
                        activeSort.direction === "asc" ? (
                          <ChevronUpIcon
                            aria-hidden
                            className="size-3.5 text-muted-foreground"
                          />
                        ) : (
                          <ChevronDownIcon
                            aria-hidden
                            className="size-3.5 text-muted-foreground"
                          />
                        )
                      ) : null}
                    </span>
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item) => (
              <TableRow key={getItemKey(item)}>
                {fields.map((field) => (
                  <TableCell
                    className={cn(
                      isWrappingField(field) && "min-w-56 whitespace-normal"
                    )}
                    key={field.id}
                  >
                    {fieldValueText(field, item, copy)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
