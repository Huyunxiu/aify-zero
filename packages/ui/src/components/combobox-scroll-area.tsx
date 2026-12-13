import type { ReactNode } from "react";

import { cn } from "../lib/utils";
import { ComboboxList } from "./combobox";
import { ScrollArea } from "./scroll-area";
import { SelectList } from "./select";

type ScrollableListProps = {
  children: ReactNode;
  maxHeight?: string;
  stickyHeader?: boolean;
  className?: string;
};

/**
 * Combobox list inside our ScrollArea with bottom-fade scroll treatment.
 */
export function ComboboxScrollArea({
  children,
  maxHeight = "max-h-60",
  stickyHeader = false,
  className,
}: ScrollableListProps) {
  return (
    <ScrollArea
      className={cn("min-h-0 flex-1", className)}
      viewportClassName={cn(
        "scroll-pb-10",
        maxHeight,
        stickyHeader ? "scroll-fade-b scroll-pt-7" : "scroll-fade scroll-pt-10"
      )}
    >
      <ComboboxList className="max-h-none overflow-visible">
        {children}
      </ComboboxList>
    </ScrollArea>
  );
}

/**
 * Select list inside our ScrollArea with bottom-fade scroll treatment.
 */
export function SelectScrollArea({
  children,
  maxHeight = "max-h-60",
  stickyHeader = false,
  className,
}: ScrollableListProps) {
  return (
    <ScrollArea
      className={cn("min-h-0 flex-1", className)}
      viewportClassName={cn(
        "scroll-pb-10",
        maxHeight,
        stickyHeader ? "scroll-fade-b scroll-pt-7" : "scroll-fade scroll-pt-10"
      )}
    >
      <SelectList className="max-h-none overflow-visible">
        {children}
      </SelectList>
    </ScrollArea>
  );
}
