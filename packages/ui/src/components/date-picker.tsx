import {
  CalendarDay,
  CalendarGrid,
  CalendarHeading,
  CalendarNext,
  CalendarPrevious,
  CalendarWeekday,
  CalendarWeekdays,
  CalendarWeeks,
  DatePicker as DatePickerPrimitive,
  DatePickerContent,
  DatePickerInput,
  DatePickerTrigger,
} from "@ui-sdk/react/date-picker"
import type * as React from "react"

import { ChevronLeftIcon, ChevronRightIcon } from "@workspace/ui/icons"
import { cn } from "@workspace/ui/lib/utils"

const navigationButtonClassName =
  "inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-1 focus-visible:outline-primary disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4"

function DatePicker({
  className,
  inputLabel,
  invalid = false,
  nextLabel,
  previousLabel,
  triggerLabel,
  ...props
}: React.ComponentProps<typeof DatePickerPrimitive> & {
  readonly inputLabel: string
  readonly invalid?: boolean
  readonly nextLabel: string
  readonly previousLabel: string
  readonly triggerLabel: string
}) {
  return (
    <DatePickerPrimitive
      aria-invalid={invalid}
      className={cn(
        "relative inline-flex h-8 w-full items-center rounded-lg border border-input bg-transparent text-sm transition-colors focus-within:outline-1 focus-within:outline-primary aria-invalid:border-destructive data-[invalid]:border-destructive dark:bg-input/30",
        className
      )}
      {...props}
    >
      <DatePickerInput
        aria-invalid={invalid}
        aria-label={inputLabel}
        className="h-full w-full min-w-0 rounded-lg border-0 bg-transparent py-1 pr-8 pl-2.5 text-sm tabular-nums outline-none placeholder:text-muted-foreground/60 focus-visible:outline-none"
      />
      <DatePickerTrigger
        aria-label={triggerLabel}
        className="absolute top-1/2 right-1 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-1 focus-visible:outline-primary [&_svg]:size-4"
      />
      <DatePickerContent
        align="start"
        className="z-50 mt-1 w-auto min-w-0 rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-md outline-hidden data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2"
      >
        <div className="flex items-center justify-between gap-2">
          <CalendarPrevious
            aria-label={previousLabel}
            className={navigationButtonClassName}
          >
            <ChevronLeftIcon aria-hidden />
          </CalendarPrevious>
          <CalendarHeading className="m-0 text-sm font-medium" />
          <CalendarNext
            aria-label={nextLabel}
            className={navigationButtonClassName}
          >
            <ChevronRightIcon aria-hidden />
          </CalendarNext>
        </div>
        <CalendarGrid className="mt-2 border-collapse">
          <CalendarWeekdays>
            {(index) => (
              <CalendarWeekday
                className="h-7 w-9 p-0 text-center align-middle text-muted-foreground text-xs font-normal"
                index={index}
              />
            )}
          </CalendarWeekdays>
          <CalendarWeeks>
            {(cell) => (
              <CalendarDay
                className="size-9 cursor-pointer rounded-md p-0 text-center align-middle text-sm tabular-nums transition-colors hover:bg-accent focus-visible:outline-1 focus-visible:outline-primary data-[disabled]:pointer-events-none data-[disabled]:opacity-40 data-[outside]:text-muted-foreground/50 data-[selected]:bg-primary data-[selected]:text-primary-foreground data-[today]:font-semibold"
                value={cell.date}
              />
            )}
          </CalendarWeeks>
        </CalendarGrid>
      </DatePickerContent>
    </DatePickerPrimitive>
  )
}

export { DatePicker }
