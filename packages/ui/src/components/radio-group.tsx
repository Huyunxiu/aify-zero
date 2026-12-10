import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";
import * as React from "react";

import { cn } from "@workspace/ui/lib/utils";

function RadioGroup({ className, ...props }: RadioGroupPrimitive.Props) {
  return (
    <RadioGroupPrimitive
      data-slot="radio-group"
      className={cn("grid gap-2.5", className)}
      {...props}
    />
  );
}

/**
 * One answer of a Radio Group.
 *
 * The label wraps the control, so a click anywhere on the row selects it. The
 * visible text names the control through `aria-labelledby`: the root renders a
 * span, and a wrapping label alone does not name it.
 */
function RadioGroupItem({
  children,
  className,
  ...props
}: RadioPrimitive.Root.Props & { children: React.ReactNode }) {
  const labelId = React.useId();

  return (
    <label
      className="group/radio flex cursor-pointer items-center gap-2 text-sm has-data-disabled:cursor-not-allowed has-data-disabled:opacity-50"
      data-slot="radio-group-item"
    >
      <RadioPrimitive.Root
        aria-labelledby={labelId}
        className={cn(
          "relative flex size-4 shrink-0 items-center justify-center rounded-full border border-input bg-transparent transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 data-checked:border-primary data-checked:bg-primary dark:bg-input/30",
          className
        )}
        data-slot="radio-group-radio"
        {...props}
      >
        <RadioPrimitive.Indicator
          className="flex items-center justify-center"
          data-slot="radio-group-indicator"
        >
          <span className="size-1.5 rounded-full bg-primary-foreground" />
        </RadioPrimitive.Indicator>
      </RadioPrimitive.Root>
      <span className="min-w-0 flex-1 leading-snug" id={labelId}>
        {children}
      </span>
    </label>
  );
}

export { RadioGroup, RadioGroupItem };
