import { formatShortcut } from "@workspace/shared/shortcut";
import type { ShortcutId } from "@workspace/shared/shortcut";
import { cn } from "@workspace/ui/lib/utils";

import { useShortcut } from "./shortcut-context";

/**
 * The keys that act for one Shortcut, drawn beside the action that owns them.
 *
 * The hint is `aria-hidden`: the button keeps its own name for a screen
 * reader, and the Shortcuts Settings Section is where the keys are read.
 */
export function ShortcutHint({
  className,
  id,
}: {
  readonly className?: string;
  readonly id: ShortcutId;
}) {
  const { bindingOf, platform } = useShortcut();
  const binding = bindingOf(id);

  if (binding === null) {
    return null;
  }

  return (
    <kbd
      aria-hidden
      className={cn(
        "pointer-events-none inline-flex shrink-0 items-center font-sans font-normal text-muted-foreground text-xs tabular-nums select-none",
        className
      )}
    >
      {formatShortcut(binding, platform)}
    </kbd>
  );
}
