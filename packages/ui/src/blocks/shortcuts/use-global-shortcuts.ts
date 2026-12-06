import { shortcutIdForEvent } from "@workspace/shared/shortcut";
import type {
  ShortcutOverrides,
  ShortcutPlatform,
} from "@workspace/shared/shortcut";
import { hasBlockingModal } from "@workspace/ui/lib/modal-layer";
import * as React from "react";

/** Whether the target sits inside the embedded terminal. */
function isInsideTerminal(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(".terminal-view") !== null;
}

export type GlobalShortcutOptions = {
  /** The recorder holds the keyboard while it is open. */
  readonly enabled: boolean;
  readonly newSession: () => void;
  readonly openSettings: () => void;
  readonly overrides: ShortcutOverrides;
  readonly platform: ShortcutPlatform;
};

/**
 * Listen for the Shortcuts that act, and run their action.
 *
 * A modal dialog pauses every Shortcut. The terminal keeps each combination
 * that presses Control, because the shell uses them; a Command combination
 * stays global, because no shell uses it.
 */
export function useGlobalShortcuts(options: GlobalShortcutOptions): void {
  const { enabled, newSession, openSettings, overrides, platform } = options;

  React.useEffect(() => {
    if (!enabled) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (hasBlockingModal()) {
        return;
      }
      if (event.ctrlKey && isInsideTerminal(event.target)) {
        return;
      }
      const id = shortcutIdForEvent(event, overrides, platform);
      if (id === null) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (id === "new-session") {
        newSession();
      } else {
        openSettings();
      }
    };

    window.addEventListener("keydown", onKeyDown, true);

    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [enabled, newSession, openSettings, overrides, platform]);
}
