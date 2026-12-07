import { formatShortcut } from "@workspace/shared/shortcut";
import type { ShortcutId } from "@workspace/shared/shortcut";
import { Kbd } from "@workspace/ui/components/kbd";

import { useShortcut } from "./shortcut-context";

/**
 * The keys that act for one Shortcut, drawn beside the action that owns them.
 *
 * The badge is `aria-hidden`: the button keeps its own name for a screen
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
    <Kbd aria-hidden className={className}>
      {formatShortcut(binding, platform)}
    </Kbd>
  );
}
