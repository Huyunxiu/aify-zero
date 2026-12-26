import type * as React from "react"
import { Switch as SwitchPrimitive, SwitchThumb } from "@ui-sdk/react/switch"

import { cn } from "@workspace/ui/lib/utils"

function Switch({
  className,
  size = "default",
  ...props
}: React.ComponentProps<typeof SwitchPrimitive> & {
  size?: "xs" | "sm" | "default" | "lg"
}) {
  return (
    <SwitchPrimitive
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer group/switch relative inline-flex shrink-0 items-center rounded-[4px] border border-transparent transition-all after:absolute after:-inset-x-3 after:-inset-y-2 aria-invalid:border-destructive data-[size=default]:h-4.5 data-[size=default]:w-8 data-[size=default]:p-px data-[size=lg]:h-5 data-[size=lg]:w-9 data-[size=lg]:p-px data-[size=sm]:h-4 data-[size=sm]:w-7 data-[size=sm]:p-px data-[size=xs]:h-3.5 data-[size=xs]:w-6 data-[size=xs]:p-px dark:aria-invalid:border-destructive/50 data-checked:bg-primary data-unchecked:bg-input dark:data-unchecked:bg-input/80 data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className
      )}
      {...props}
    >
      <SwitchThumb
        data-slot="switch-thumb"
        className="pointer-events-none block rounded-[2px] bg-background shadow-xs ring-0 transition-transform group-data-[size=default]/switch:size-3.5 group-data-[size=default]/switch:data-checked:translate-x-3.5 group-data-[size=default]/switch:data-unchecked:translate-x-0 group-data-[size=lg]/switch:size-4 group-data-[size=lg]/switch:data-checked:translate-x-4 group-data-[size=lg]/switch:data-unchecked:translate-x-0 group-data-[size=sm]/switch:size-3 group-data-[size=sm]/switch:data-checked:translate-x-3 group-data-[size=sm]/switch:data-unchecked:translate-x-0 group-data-[size=xs]/switch:size-2.5 group-data-[size=xs]/switch:data-checked:translate-x-2.5 group-data-[size=xs]/switch:data-unchecked:translate-x-0 dark:data-checked:bg-primary-foreground dark:data-unchecked:bg-foreground"
      />
    </SwitchPrimitive>
  )
}

export { Switch }
