import {
  Radio as RadioPrimitive,
  RadioGroup as RadioGroupPrimitive,
  RadioIndicator as RadioIndicatorPrimitive,
} from "@ui-sdk/react/radio";
import * as React from "react";

import { cn } from "@workspace/ui/lib/utils";

function RadioGroup({
  className,
  ...props
}: React.ComponentProps<typeof RadioGroupPrimitive>) {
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
 * button, and a wrapping label alone does not name it.
 */
function RadioGroupItem({
  children,
  className,
  ...props
}: React.ComponentProps<typeof RadioPrimitive> & { children: React.ReactNode }) {
  const labelId = React.useId();

  return (
    <label
      className="group/radio flex cursor-pointer items-center gap-2 text-sm has-data-disabled:cursor-not-allowed has-data-disabled:opacity-50"
      data-slot="radio-group-item"
    >
      <RadioPrimitive
        aria-labelledby={labelId}
        className={cn(
          "relative flex size-4 shrink-0 items-center justify-center rounded-full border border-input bg-transparent transition-colors data-checked:border-primary data-checked:bg-primary dark:bg-input/30",
          className
        )}
        data-slot="radio"
        {...props}
      >
        <RadioIndicatorPrimitive
          className="flex items-center justify-center"
          data-slot="radio-indicator"
        >
          <span className="size-1.5 rounded-full bg-primary-foreground" />
        </RadioIndicatorPrimitive>
      </RadioPrimitive>
      <span className="min-w-0 flex-1 leading-snug" id={labelId}>
        {children}
      </span>
    </label>
  );
}

export { RadioGroup, RadioGroupItem };
