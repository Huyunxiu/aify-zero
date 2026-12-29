import {
  SegmentedControl as SegmentedControlPrimitive,
  SegmentedControlIndicator,
  SegmentedControlItem as SegmentedControlItemPrimitive,
} from "@ui-sdk/react/segmented-control";
import * as React from "react";
import { cn } from "@workspace/ui/lib/utils";

export type SegmentedControlSize = "default" | "lg" | "sm";

export const segmentedControlItemSizeClassNames: Record<
  SegmentedControlSize,
  string
> = {
  default: "h-7 px-[calc(--spacing(2.5)-1px)]",
  lg: "h-8 px-[calc(--spacing(3)-1px)]",
  sm: "h-6 px-[calc(--spacing(2)-1px)]",
};

export const segmentedControlItemLayoutClassName =
  "gap-1.5 [&_svg:not([class*='opacity-'])]:opacity-80 [&_svg:not([class*='size-'])]:size-4.5 sm:[&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:-mx-0.5 [&_svg]:shrink-0";

export const segmentedControlIndicatorSurfaceClassName =
  "rounded-md border border-border bg-card shadow-2xs dark:bg-input";

const SegmentedControlContext: React.Context<SegmentedControlSize> =
  React.createContext<SegmentedControlSize>("default");

export function SegmentedControl<Value extends string = string>({
  className,
  children,
  size = "default",
  ...props
}: Omit<
  React.ComponentProps<typeof SegmentedControlPrimitive<Value>>,
  "children"
> & {
  children?: React.ReactNode;
  size?: SegmentedControlSize;
}): React.ReactElement {
  return (
    <SegmentedControlContext.Provider value={size}>
      <SegmentedControlPrimitive
        {...props}
        className={cn(
          "relative z-0 flex w-fit items-center justify-center gap-0.5 rounded-lg bg-muted p-0.5",
          className
        )}
        data-size={size}
      >
        {children}
        <SegmentedControlIndicator
          className={cn(
            "pointer-events-none absolute top-[var(--segmented-control-indicator-top)] left-[var(--segmented-control-indicator-left)] -z-1 h-[var(--segmented-control-indicator-height)] w-[var(--segmented-control-indicator-width)] transition-[width,height,top,left] duration-200 ease-in-out motion-reduce:transition-none [&:not([data-visible])]:hidden",
            "data-[activation-direction=none]:transition-none",
            segmentedControlIndicatorSurfaceClassName
          )}
        />
      </SegmentedControlPrimitive>
    </SegmentedControlContext.Provider>
  );
}

export function SegmentedControlItem({
  className,
  render,
  size,
  type,
  ...props
}: React.ComponentProps<typeof SegmentedControlItemPrimitive> & {
  size?: SegmentedControlSize;
}): React.ReactElement {
  const contextSize = React.useContext(SegmentedControlContext);
  const resolvedSize = size ?? contextSize;

  return (
    <SegmentedControlItemPrimitive
      {...props}
      className={cn(
        "relative inline-flex shrink-0 cursor-pointer select-none items-center justify-center whitespace-nowrap rounded-md border border-transparent font-medium text-base text-muted-foreground/72 transition-colors hover:bg-transparent hover:text-muted-foreground disabled:pointer-events-none disabled:opacity-64 data-disabled:pointer-events-none data-disabled:opacity-64 sm:text-sm",
        "data-checked:border-border data-checked:bg-card data-checked:text-foreground data-checked:shadow-2xs dark:data-checked:bg-input",
        "[:has(>[data-slot=segmented-control-indicator][data-visible])>&]:border-transparent! [:has(>[data-slot=segmented-control-indicator][data-visible])>&]:bg-transparent! [:has(>[data-slot=segmented-control-indicator][data-visible])>&]:shadow-none!",
        segmentedControlItemLayoutClassName,
        segmentedControlItemSizeClassNames[resolvedSize],
        className
      )}
      data-size={resolvedSize}
      render={render}
      type={type ?? (render === undefined ? "button" : undefined)}
    />
  );
}
