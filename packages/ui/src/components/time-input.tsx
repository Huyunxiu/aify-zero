import { TimeInput as TimeInputPrimitive } from "@ui-sdk/react/time-input"
import type * as React from "react"

import { cn } from "@workspace/ui/lib/utils"

function TimeInput({
  className,
  ...props
}: React.ComponentProps<typeof TimeInputPrimitive>) {
  return (
    <TimeInputPrimitive
      data-slot="time-input"
      className={cn(
        "inline-flex h-8 items-center self-start rounded-lg border border-input bg-transparent px-2.5 text-sm tabular-nums transition-colors focus-within:outline-1 focus-within:outline-primary aria-invalid:border-destructive dark:bg-input/30 [&_[data-slot='time-input-segment']]:h-6 [&_[data-slot='time-input-segment']]:rounded-sm [&_[data-slot='time-input-segment']]:border-0 [&_[data-slot='time-input-segment']]:bg-transparent [&_[data-slot='time-input-segment']]:text-center [&_[data-slot='time-input-segment']:focus-visible]:outline-none [&_[data-slot='time-input-segment']:focus]:bg-primary [&_[data-slot='time-input-segment']:focus]:text-primary-foreground [&_[data-slot='time-input-segment']:not([data-type='literal'])]:w-6 [&_[data-slot='time-input-segment'][data-type='dayPeriod']]:w-auto [&_[data-slot='time-input-segment'][data-type='dayPeriod']]:min-w-7 [&_[data-slot='time-input-segment'][data-type='dayPeriod']]:px-0.5 [&_[data-slot='time-input-segment'][data-type='literal']]:px-0.5 [&_[data-slot='time-input-segment'][data-type='literal']]:text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

export { TimeInput }
