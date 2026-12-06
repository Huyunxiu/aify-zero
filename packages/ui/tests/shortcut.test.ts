import { describe, expect, test } from "vitest";

import {
  createShortcut,
  isShortcutAvailable,
  matchesShortcut,
} from "../src/lib/shortcut";
import type { ShortcutEvent } from "../src/lib/shortcut";

/** One key event, with every modifier released unless a test presses it. */
function press(overrides: Partial<ShortcutEvent> = {}): ShortcutEvent {
  return {
    altKey: false,
    ctrlKey: false,
    key: "n",
    metaKey: false,
    shiftKey: false,
    ...overrides,
  };
}

describe("new session shortcut", () => {
  test("an Apple platform shows Meta in the badge and reads Meta in the handler", () => {
    const shortcut = createShortcut("n", "MacIntel");

    expect(shortcut.label).toBe("⌘N");
    expect(shortcut.ariaLabel).toBe("Meta+N");
    expect(shortcut.modifier).toBe("meta");
    expect(matchesShortcut(press({ metaKey: true }), shortcut)).toBeTruthy();
    expect(matchesShortcut(press({ ctrlKey: true }), shortcut)).toBeFalsy();
  });

  test("other platforms show Control in the badge and read Control in the handler", () => {
    const shortcut = createShortcut("n", "Win32");

    expect(shortcut.label).toBe("Ctrl+N");
    expect(shortcut.ariaLabel).toBe("Control+N");
    expect(shortcut.modifier).toBe("ctrl");
    expect(matchesShortcut(press({ ctrlKey: true }), shortcut)).toBeTruthy();
    expect(matchesShortcut(press({ metaKey: true }), shortcut)).toBeFalsy();
  });

  test("the handler ignores an extra modifier, a held key, and an IME composition", () => {
    const shortcut = createShortcut("n", "MacIntel");

    expect(
      matchesShortcut(press({ metaKey: true, shiftKey: true }), shortcut)
    ).toBeFalsy();
    expect(
      matchesShortcut(press({ altKey: true, metaKey: true }), shortcut)
    ).toBeFalsy();
    expect(
      matchesShortcut(press({ metaKey: true, repeat: true }), shortcut)
    ).toBeFalsy();
    expect(
      matchesShortcut(press({ isComposing: true, metaKey: true }), shortcut)
    ).toBeFalsy();
  });

  test("the key matches without regard to case", () => {
    const shortcut = createShortcut("n", "Win32");

    expect(
      matchesShortcut(press({ ctrlKey: true, key: "N" }), shortcut)
    ).toBeTruthy();
    expect(
      matchesShortcut(press({ ctrlKey: true, key: "m" }), shortcut)
    ).toBeFalsy();
  });
});

describe("shortcut availability", () => {
  test("an Apple browser gives the page the key", () => {
    expect(
      isShortcutAvailable(createShortcut("n", "MacIntel"), false)
    ).toBeTruthy();
  });

  test("a non-Apple browser keeps the key for a new window", () => {
    expect(
      isShortcutAvailable(createShortcut("n", "Win32"), false)
    ).toBeFalsy();
    expect(
      isShortcutAvailable(createShortcut("n", "Linux x86_64"), false)
    ).toBeFalsy();
  });

  test("the desktop shell gives the page the key on every platform", () => {
    expect(
      isShortcutAvailable(createShortcut("n", "Win32"), true)
    ).toBeTruthy();
    expect(
      isShortcutAvailable(createShortcut("n", "Linux x86_64"), true)
    ).toBeTruthy();
  });
});
