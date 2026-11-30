import type { ReactNode } from "react";

import { cn } from "@workspace/ui/lib/utils";

import { ComboboxList } from "./combobox";
import { ScrollArea } from "./scroll-area";

type ComboboxScrollAreaProps = {
  /** The filtered rows, as a render function over the items or as plain children. */
  children: ReactNode | ((item: any, index: number) => ReactNode);
  /** Extra classes for the scroll area itself. */
  className?: string;
  /** Height cap of the scroller; the popup shrinks below it when it must. */
  maxHeight?: string;
  /**
   * Whether a group name sticks to the top edge.
   *
   * A faded top would fade that name, so a list with one fades only its bottom
   * edge. Both cases reserve room at the top for what covers a picked row.
   */
  stickyHeader?: boolean;
};

/**
 * The scrolling list of a Combobox.
 *
 * Base UI's list does not scroll when the popup has a ScrollArea of its own: a
 * list that keeps `overflow-y-auto` becomes a second scroller with no height
 * cap, and a sticky group name then has nothing to stick to. So the classes
 * that turn the list into a scroller are dropped here, once.
 *
 * The scroll padding keeps a row that the keyboard scrolls into view clear of
 * the edges, where the fade or the sticky name would hide it.
 */
export function ComboboxScrollArea({
  children,
  className,
  maxHeight = "max-h-72",
  stickyHeader = false,
}: ComboboxScrollAreaProps) {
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
