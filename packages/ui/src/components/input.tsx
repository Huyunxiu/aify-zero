import * as React from "react"
import { Input as InputPrimitive } from "@ui-sdk/react/input"

import { cn } from "@workspace/ui/lib/utils"

function normalizeInputValue(
  value: string | number | readonly string[] | undefined
): string | undefined {
  if (value === undefined) return undefined
  if (Array.isArray(value)) return value.join(",")
  return String(value)
}

function Input({
  className,
  defaultValue,
  type,
  value,
  ...props
}: Omit<React.ComponentProps<typeof InputPrimitive>, "value" | "defaultValue"> & {
  defaultValue?: string | number | readonly string[]
  value?: string | number | readonly string[]
}) {
  return (
    <InputPrimitive
      type={type}
      value={normalizeInputValue(value)}
      defaultValue={normalizeInputValue(defaultValue)}
      data-slot="input"
      className={cn(
        "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base transition-colors file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground/60 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50",
        className
      )}
      {...props}
    />
  )
}

export { Input }
