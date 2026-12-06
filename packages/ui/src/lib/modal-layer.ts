/**
 * The attribute that marks a route overlay.
 *
 * Settings and one Bot's settings are dialogs, but they are also addresses:
 * they cover the session without blocking a global Shortcut. A modal dialog is
 * not an address, and Shortcuts pause while one is open. The marker is what
 * tells the two apart, and it is written once so a layout cannot misspell it.
 */
export const ROUTE_OVERLAY_PROPS = { "data-route-overlay": "" } as const;

/** Whether a modal dialog, rather than a route overlay, stands on screen. */
export function hasBlockingModal(): boolean {
  if (typeof document === "undefined") {
    return false;
  }

  return (
    document.querySelector(
      '[data-slot="alert-dialog-content"], [data-slot="dialog-content"]:not([data-route-overlay])'
    ) !== null
  );
}

/** Whether the focused element is inside the embedded terminal. */
export function isInsideTerminal(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(".terminal-view") !== null;
}
