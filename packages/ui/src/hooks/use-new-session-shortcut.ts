import { useEffect } from "react";

import { matchesShortcut, NEW_SESSION_SHORTCUT } from "../lib/shortcut";

/**
 * Run `createSession` on the new session shortcut, once per enabled caller.
 *
 * `enabled` is the same judgment that renders the keycap. An environment that
 * does not give the page this key adds no listener.
 */
export function useNewSessionShortcut(
  createSession: () => void,
  enabled: boolean
): void {
  useEffect(() => {
    if (!enabled) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        !matchesShortcut(event, NEW_SESSION_SHORTCUT)
      ) {
        return;
      }

      event.preventDefault();
      createSession();
    };

    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [createSession, enabled]);
}
