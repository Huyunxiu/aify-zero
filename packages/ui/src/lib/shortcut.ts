import { isDesktopShell } from "./desktop";

/**
 * One keyboard shortcut and the text that tells the reader about it.
 *
 * The handler reads `key` and `modifier`. The keycap badge reads `label`, and
 * `aria-keyshortcuts` reads `ariaLabel`. The three values come from one object,
 * so a badge cannot show a key that the handler does not accept.
 */
export type Shortcut = {
  /** The key that the reader presses, in lowercase. */
  key: string;
  /** The platform modifier: Meta on Apple platforms, Control elsewhere. */
  modifier: "meta" | "ctrl";
  /** The keycap text. */
  label: string;
  /** The value of `aria-keyshortcuts`. */
  ariaLabel: string;
};

/** The part of a key event that a shortcut reads. A `KeyboardEvent` fits. */
export type ShortcutEvent = {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
};

/**
 * Build the shortcut for one platform.
 *
 * `platform` is `navigator.platform`, its user-agent fallback, or a test value
 * such as `MacIntel` or `Win32`.
 */
export function createShortcut(key: string, platform: string): Shortcut {
  const apple = /mac|iphone|ipad|ipod/i.test(platform);
  const upper = key.toUpperCase();

  return {
    key: key.toLowerCase(),
    modifier: apple ? "meta" : "ctrl",
    ariaLabel: apple ? `Meta+${upper}` : `Control+${upper}`,
    label: apple ? `⌘${upper}` : `Ctrl+${upper}`,
  };
}

/** The platform string from the browser, or an empty string outside a browser. */
function platformName(): string {
  if (typeof navigator === "undefined") {
    return "";
  }

  return navigator.platform || navigator.userAgent;
}

/** Start a new session. */
export const NEW_SESSION_SHORTCUT = createShortcut("n", platformName());

/**
 * Whether the environment gives the shortcut to the page.
 *
 * A browser keeps Control+N for a new window on a non-Apple platform. The
 * desktop shell and every Apple platform give the key to the page.
 */
export function isShortcutAvailable(
  shortcut: Shortcut,
  desktop: boolean
): boolean {
  return desktop || shortcut.modifier === "meta";
}

/** Whether the new session shortcut works in this environment. */
export const NEW_SESSION_SHORTCUT_AVAILABLE = isShortcutAvailable(
  NEW_SESSION_SHORTCUT,
  isDesktopShell
);

/** Whether one key event invokes one shortcut. */
export function matchesShortcut(
  event: ShortcutEvent,
  shortcut: Shortcut
): boolean {
  if (event.repeat === true || event.isComposing === true) {
    return false;
  }

  if (event.altKey || event.shiftKey) {
    return false;
  }

  if (event.key.toLowerCase() !== shortcut.key) {
    return false;
  }

  if (shortcut.modifier === "meta") {
    return event.metaKey && !event.ctrlKey;
  }

  return event.ctrlKey && !event.metaKey;
}
