import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@ui-sdk/react/command";
import { SearchIcon } from "@workspace/ui/icons";
import { cn } from "@workspace/ui/lib/utils";
import type * as React from "react";

export function PickerCommand({
  className,
  ...props
}: React.ComponentProps<typeof Command>) {
  return (
    <Command className={cn("flex flex-col gap-2", className)} {...props} />
  );
}

export function PickerCommandInput({
  className,
  ...props
}: React.ComponentProps<typeof CommandInput>) {
  return (
    <div className="relative">
      <SearchIcon
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
      />
      <CommandInput
        className={cn(
          "h-8 w-full rounded-lg border border-input bg-transparent pr-2.5 pl-8 text-sm outline-hidden transition-colors placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30",
          className
        )}
        {...props}
      />
    </div>
  );
}

export function PickerCommandList({
  className,
  ...props
}: React.ComponentProps<typeof CommandList>) {
  return (
    <CommandList
      className={cn("max-h-64 overflow-y-auto outline-hidden", className)}
      {...props}
    />
  );
}

export function PickerCommandEmpty({
  className,
  ...props
}: React.ComponentProps<typeof CommandEmpty>) {
  return (
    <CommandEmpty
      className={cn(
        "hidden py-5 text-center text-muted-foreground text-sm data-empty:block",
        className
      )}
      {...props}
    />
  );
}

export function PickerCommandItem({
  className,
  ...props
}: React.ComponentProps<typeof CommandItem>) {
  return (
    <CommandItem
      className={cn(
        "flex min-h-8 cursor-default items-center gap-2 rounded-md px-2 text-sm select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-accent data-highlighted:text-accent-foreground",
        className
      )}
      {...props}
    />
  );
}
