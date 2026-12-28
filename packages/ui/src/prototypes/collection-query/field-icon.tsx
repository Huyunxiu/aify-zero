import { cn } from "@workspace/ui/lib/utils";

import type { CollectionField, CollectionFieldOption } from "./query";

type FieldIconProps<T> = {
  readonly className?: string;
  readonly field: CollectionField<T>;
  readonly option?: CollectionFieldOption;
};

export function FieldIcon<T>({ className, field, option }: FieldIconProps<T>) {
  const Icon = option?.icon ?? field.icon;

  if (Icon === undefined) {
    return null;
  }

  return (
    <Icon
      aria-hidden
      className={cn(
        "size-4 shrink-0",
        option?.iconClassName ?? "text-muted-foreground",
        className
      )}
    />
  );
}
