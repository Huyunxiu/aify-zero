import type { ShortcutBinding } from "@workspace/shared/shortcut";
import { describe, expect, test } from "vitest";

import { isShortcutAvailable } from "../src/blocks/shortcuts/availability";

const MOD_N: ShortcutBinding = { key: "KeyN", modifiers: ["mod"] };
const MOD_COMMA: ShortcutBinding = { key: "Comma", modifiers: ["mod"] };
const MOD_T: ShortcutBinding = { key: "KeyT", modifiers: ["mod"] };
const ALT_K: ShortcutBinding = { key: "KeyK", modifiers: ["alt"] };

describe("Shortcut availability", () => {
  test("the desktop shell gives every combination to the page", () => {
    expect(isShortcutAvailable(MOD_N, "mac", true)).toBeTruthy();
    expect(isShortcutAvailable(MOD_N, "other", true)).toBeTruthy();
    expect(isShortcutAvailable(MOD_COMMA, "mac", true)).toBeTruthy();
  });

  test("a browser keeps Mod N and Mod T for a new window and tab", () => {
    expect(isShortcutAvailable(MOD_N, "mac", false)).toBeFalsy();
    expect(isShortcutAvailable(MOD_N, "other", false)).toBeFalsy();
    expect(isShortcutAvailable(MOD_T, "mac", false)).toBeFalsy();
    expect(isShortcutAvailable(MOD_T, "other", false)).toBeFalsy();
  });

  test("a browser on macOS keeps Mod comma for its own settings", () => {
    expect(isShortcutAvailable(MOD_COMMA, "mac", false)).toBeFalsy();
    expect(isShortcutAvailable(MOD_COMMA, "other", false)).toBeTruthy();
  });

  test("a browser gives a combination that it does not own to the page", () => {
    expect(isShortcutAvailable(ALT_K, "mac", false)).toBeTruthy();
    expect(isShortcutAvailable(ALT_K, "other", false)).toBeTruthy();
  });
});
