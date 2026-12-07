import type {
  ShortcutBinding,
  ShortcutOverrides,
} from "@workspace/shared/shortcut";
import { describe, expect, test } from "vitest";

import {
  actingShortcutOverrides,
  isShortcutAvailable,
} from "../src/blocks/shortcuts/availability";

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

describe("Acting Shortcut overrides", () => {
  test("the desktop shell keeps every default", () => {
    expect(actingShortcutOverrides({}, "mac", true)).toStrictEqual({});
    expect(actingShortcutOverrides({}, "other", true)).toStrictEqual({});
  });

  test("a browser treats a browser-owned default as cleared", () => {
    const mac = actingShortcutOverrides({}, "mac", false);
    expect(mac["new-session"]).toBeNull();
    expect(mac["open-settings"]).toBeNull();

    const other = actingShortcutOverrides({}, "other", false);
    expect(other["new-session"]).toBeNull();
    expect(other["open-settings"]).toBeUndefined();
  });

  test("a saved binding stays even when the browser keeps its keys", () => {
    const saved: ShortcutOverrides = {
      "new-session": MOD_T,
    };

    expect(
      actingShortcutOverrides(saved, "mac", false)["new-session"]
    ).toStrictEqual(MOD_T);
    expect(
      actingShortcutOverrides(saved, "other", false)["new-session"]
    ).toStrictEqual(MOD_T);
    expect(
      actingShortcutOverrides(saved, "mac", true)["new-session"]
    ).toStrictEqual(MOD_T);
  });

  test("a saved binding of a default combination stays", () => {
    const saved: ShortcutOverrides = {
      "new-session": MOD_N,
      "open-settings": MOD_COMMA,
    };

    expect(actingShortcutOverrides(saved, "mac", false)).toStrictEqual(saved);
    expect(actingShortcutOverrides(saved, "other", false)).toStrictEqual(saved);
  });

  test("a cleared Shortcut stays cleared", () => {
    const saved: ShortcutOverrides = { "open-settings": null };

    expect(
      actingShortcutOverrides(saved, "mac", false)["open-settings"]
    ).toBeNull();
    expect(
      actingShortcutOverrides(saved, "other", true)["open-settings"]
    ).toBeNull();
  });
});
