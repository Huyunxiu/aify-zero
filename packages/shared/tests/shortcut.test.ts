import { describe, expect, test } from "vitest";

import {
  DEFAULT_SHORTCUT_OVERRIDES,
  findResolvedConflict,
  formatShortcut,
  normalizeShortcutOverrides,
  recordShortcut,
  resetShortcut,
  resolveShortcut,
  resolveShortcuts,
  SHORTCUT_IDS,
  shortcutIdForEvent,
  shortcutOverridesSchema,
  shortcutsConflict,
} from "../src/shortcut";
import type {
  ShortcutBinding,
  ShortcutEvent,
  ShortcutOverrides,
} from "../src/shortcut";

function press(
  code: string,
  options: Partial<ShortcutEvent> = {}
): ShortcutEvent {
  return {
    altKey: false,
    code,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...options,
  };
}

const binding = (
  key: string,
  modifiers: ShortcutBinding["modifiers"]
): ShortcutBinding => ({ key, modifiers });

describe("Platform modifiers", () => {
  test("Option+Command+N starts a Session on macOS, and Ctrl+Alt+N does on Windows and Linux", () => {
    expect(
      shortcutIdForEvent(
        press("KeyN", { altKey: true, metaKey: true }),
        DEFAULT_SHORTCUT_OVERRIDES,
        "mac"
      )
    ).toBe("new-session");
    expect(
      shortcutIdForEvent(
        press("KeyN", { altKey: true, ctrlKey: true }),
        DEFAULT_SHORTCUT_OVERRIDES,
        "other"
      )
    ).toBe("new-session");
    expect(
      shortcutIdForEvent(
        press("KeyN", { metaKey: true }),
        DEFAULT_SHORTCUT_OVERRIDES,
        "mac"
      )
    ).toBeNull();
    expect(
      shortcutIdForEvent(
        press("KeyN", { altKey: true, metaKey: true }),
        DEFAULT_SHORTCUT_OVERRIDES,
        "other"
      )
    ).toBeNull();
  });

  test("Option+Command+, and Ctrl+Alt+, open Settings", () => {
    expect(
      shortcutIdForEvent(
        press("Comma", { altKey: true, metaKey: true }),
        DEFAULT_SHORTCUT_OVERRIDES,
        "mac"
      )
    ).toBe("open-settings");
    expect(
      shortcutIdForEvent(
        press("Comma", { altKey: true, ctrlKey: true }),
        DEFAULT_SHORTCUT_OVERRIDES,
        "other"
      )
    ).toBe("open-settings");
  });

  test("Control and Command are different modifiers on macOS", () => {
    const overrides: ShortcutOverrides = {
      "new-session": binding("KeyN", ["ctrl"]),
    };

    expect(
      shortcutIdForEvent(press("KeyN", { ctrlKey: true }), overrides, "mac")
    ).toBe("new-session");
    expect(
      shortcutIdForEvent(press("KeyN", { metaKey: true }), overrides, "mac")
    ).toBeNull();
  });

  test("Control recorded on macOS is still Control on Windows and Linux", () => {
    const overrides: ShortcutOverrides = {
      "new-session": binding("KeyN", ["ctrl"]),
    };

    expect(
      shortcutIdForEvent(press("KeyN", { ctrlKey: true }), overrides, "other")
    ).toBe("new-session");
  });

  test("A key does not act while the input method composes", () => {
    expect(
      shortcutIdForEvent(
        press("KeyN", { altKey: true, isComposing: true, metaKey: true }),
        DEFAULT_SHORTCUT_OVERRIDES,
        "mac"
      )
    ).toBeNull();
  });

  test("An extra modifier does not match a Shortcut", () => {
    expect(
      shortcutIdForEvent(
        press("KeyN", {
          altKey: true,
          metaKey: true,
          shiftKey: true,
        }),
        DEFAULT_SHORTCUT_OVERRIDES,
        "mac"
      )
    ).toBeNull();
  });

  test("A repeated key does not act", () => {
    expect(
      shortcutIdForEvent(
        press("KeyN", { altKey: true, metaKey: true, repeat: true }),
        DEFAULT_SHORTCUT_OVERRIDES,
        "mac"
      )
    ).toBeNull();
  });
});

describe("Sparse overrides", () => {
  test("No override uses the built-in default", () => {
    expect(resolveShortcut("new-session", {})).toStrictEqual(
      binding("KeyN", ["mod", "alt"])
    );
  });

  test("A cleared Shortcut no longer listens", () => {
    const overrides: ShortcutOverrides = { "new-session": null };

    expect(resolveShortcut("new-session", overrides)).toBeNull();
    expect(
      shortcutIdForEvent(
        press("KeyN", { altKey: true, ctrlKey: true }),
        overrides,
        "other"
      )
    ).toBeNull();
  });

  test("A reset drops only its own override", () => {
    const overrides: ShortcutOverrides = {
      "new-session": binding("KeyK", ["alt"]),
      "open-settings": null,
    };

    expect(resetShortcut("new-session", overrides)).toStrictEqual({
      "open-settings": null,
    });
    expect(resetShortcut("open-settings", overrides)).toStrictEqual({
      "new-session": binding("KeyK", ["alt"]),
    });
  });

  test("A reset of a Shortcut without an override leaves the map unchanged", () => {
    expect(resetShortcut("new-session", {})).toStrictEqual({});
  });

  test("A custom binding replaces its default, and the other Shortcut keeps its own", () => {
    const overrides: ShortcutOverrides = {
      "new-session": binding("KeyK", ["alt", "shift"]),
    };

    expect(
      shortcutIdForEvent(
        press("KeyK", { altKey: true, shiftKey: true }),
        overrides,
        "mac"
      )
    ).toBe("new-session");
    expect(
      shortcutIdForEvent(
        press("KeyN", { altKey: true, metaKey: true }),
        overrides,
        "mac"
      )
    ).toBeNull();
    expect(
      shortcutIdForEvent(
        press("Comma", { altKey: true, metaKey: true }),
        overrides,
        "mac"
      )
    ).toBe("open-settings");
  });
});

describe("Recording", () => {
  const context = {
    id: "new-session",
    overrides: DEFAULT_SHORTCUT_OVERRIDES,
  } as const;

  test("Command+N records the logical modifier mod, whatever the platform", () => {
    expect(
      recordShortcut(press("KeyN", { metaKey: true }), "mac", context)
    ).toStrictEqual({
      binding: binding("KeyN", ["mod"]),
      status: "recorded",
    });
  });

  test("A modifier key alone keeps waiting", () => {
    expect(
      recordShortcut(press("MetaLeft", { metaKey: true }), "mac", context)
    ).toStrictEqual({ status: "pending" });
  });

  test("A combination without Mod, Alt, or Ctrl is refused", () => {
    expect(recordShortcut(press("KeyN"), "mac", context)).toStrictEqual({
      problem: "modifier-required",
      status: "rejected",
    });
    expect(
      recordShortcut(press("KeyN", { shiftKey: true }), "mac", context)
    ).toStrictEqual({ problem: "modifier-required", status: "rejected" });
  });

  test("Command and Control cannot be used together", () => {
    expect(
      recordShortcut(
        press("KeyN", { ctrlKey: true, metaKey: true }),
        "mac",
        context
      )
    ).toStrictEqual({ problem: "mod-and-ctrl", status: "rejected" });
  });

  test("The system, editor, and sidebar combinations are reserved", () => {
    for (const [code, options] of [
      ["KeyC", { metaKey: true }],
      ["KeyV", { metaKey: true }],
      ["KeyX", { metaKey: true }],
      ["KeyA", { metaKey: true }],
      ["KeyZ", { metaKey: true }],
      ["KeyZ", { metaKey: true, shiftKey: true }],
      ["KeyQ", { metaKey: true }],
      ["KeyW", { metaKey: true }],
      ["KeyH", { metaKey: true }],
      ["KeyM", { metaKey: true }],
      ["KeyR", { metaKey: true }],
      ["KeyB", { metaKey: true }],
    ] as const) {
      expect(
        recordShortcut(press(code, options), "mac", context)
      ).toStrictEqual({ problem: "reserved", status: "rejected" });
    }
  });

  test("Control+C is refused because Windows and Linux reserve it", () => {
    expect(
      recordShortcut(press("KeyC", { ctrlKey: true }), "mac", context)
    ).toStrictEqual({ problem: "reserved", status: "rejected" });
  });

  test("A key that cannot hold a Shortcut is refused", () => {
    expect(
      recordShortcut(press("ArrowUp", { metaKey: true }), "mac", context)
    ).toStrictEqual({ problem: "unsupported-key", status: "rejected" });
  });

  test("A conflict names the other Shortcut", () => {
    expect(
      recordShortcut(press("KeyN", { altKey: true, ctrlKey: true }), "mac", {
        id: "open-settings",
        overrides: DEFAULT_SHORTCUT_OVERRIDES,
      })
    ).toStrictEqual({
      conflictId: "new-session",
      problem: "conflict",
      status: "rejected",
    });
  });

  test("A composing key keeps waiting", () => {
    expect(
      recordShortcut(
        press("KeyN", { isComposing: true, metaKey: true }),
        "mac",
        context
      )
    ).toStrictEqual({ status: "pending" });
  });

  test("Recording the same Shortcut again is not a conflict", () => {
    expect(
      recordShortcut(press("KeyK", { metaKey: true }), "mac", {
        id: "new-session",
        overrides: { "new-session": binding("KeyK", ["mod"]) },
      })
    ).toStrictEqual({
      binding: binding("KeyK", ["mod"]),
      status: "recorded",
    });
  });
});

describe("Conflicts", () => {
  test("A platform translation that lands on the same keys is a conflict", () => {
    expect(
      shortcutsConflict(binding("KeyN", ["mod"]), binding("KeyN", ["ctrl"]))
    ).toBeTruthy();
  });

  test("A different key or modifier is not a conflict", () => {
    expect(
      shortcutsConflict(binding("KeyN", ["mod"]), binding("KeyN", ["alt"]))
    ).toBeFalsy();
    expect(
      shortcutsConflict(binding("KeyN", ["mod"]), binding("KeyM", ["mod"]))
    ).toBeFalsy();
  });

  test("Two Shortcuts on one key report the pair", () => {
    const overrides: ShortcutOverrides = {
      "new-session": binding("KeyJ", ["mod"]),
      "open-settings": binding("KeyJ", ["mod"]),
    };

    expect(findResolvedConflict(overrides)).toStrictEqual({
      first: "new-session",
      second: "open-settings",
    });
    expect(
      findResolvedConflict({ "new-session": binding("KeyJ", ["mod"]) })
    ).toBeNull();
  });

  test("A conflict after a reset always involves the reset Shortcut", () => {
    const values = [
      undefined,
      null,
      binding("KeyK", ["alt"]),
      binding("Comma", ["mod"]),
      binding("Comma", ["mod", "alt"]),
    ] as const;
    let conflicts = 0;
    let withoutTheReset = 0;

    for (const resetId of SHORTCUT_IDS) {
      for (const newSession of values) {
        for (const openSettings of values) {
          const overrides: ShortcutOverrides = {};
          if (newSession !== undefined) {
            overrides["new-session"] = newSession;
          }
          if (openSettings !== undefined) {
            overrides["open-settings"] = openSettings;
          }
          const conflict = findResolvedConflict(
            resetShortcut(resetId, overrides)
          );
          if (conflict !== null) {
            conflicts += 1;
            if (conflict.first !== resetId && conflict.second !== resetId) {
              withoutTheReset += 1;
            }
          }
        }
      }
    }

    expect(conflicts).toBeGreaterThan(0);
    expect(withoutTheReset).toBe(0);
  });
});

describe("Registry", () => {
  test("No two built-in bindings use the same keys", () => {
    const defaults = resolveShortcuts({});

    expect(
      defaults.some((entry, index) =>
        defaults
          .slice(index + 1)
          .some((other) => shortcutsConflict(entry.binding, other.binding))
      )
    ).toBeFalsy();
  });
});

describe("Normalization", () => {
  test("A missing value gives empty overrides", () => {
    expect(normalizeShortcutOverrides()).toStrictEqual({});
  });

  test("An unknown Shortcut id is dropped", () => {
    expect(
      normalizeShortcutOverrides({
        "unknown-action": binding("KeyN", ["mod"]),
      })
    ).toStrictEqual({});
  });

  test("A malformed entry is dropped, and a usable one is kept", () => {
    expect(
      normalizeShortcutOverrides({
        "new-session": { key: 7, modifiers: ["mod"] },
        "open-settings": binding("KeyK", ["alt"]),
      })
    ).toStrictEqual({ "open-settings": binding("KeyK", ["alt"]) });
  });

  test("A reserved combination is dropped", () => {
    expect(
      normalizeShortcutOverrides({ "new-session": binding("KeyC", ["mod"]) })
    ).toStrictEqual({});
  });

  test("A cleared entry stays null", () => {
    expect(normalizeShortcutOverrides({ "new-session": null })).toStrictEqual({
      "new-session": null,
    });
  });

  test("A conflict keeps the first entry, and the later one is dropped", () => {
    expect(
      normalizeShortcutOverrides({
        "new-session": binding("KeyJ", ["mod"]),
        "open-settings": binding("KeyJ", ["mod"]),
      })
    ).toStrictEqual({ "new-session": binding("KeyJ", ["mod"]) });
  });

  test("A cleared Shortcut frees its keys for another Shortcut", () => {
    expect(
      normalizeShortcutOverrides({
        "new-session": binding("Comma", ["mod", "alt"]),
        "open-settings": null,
      })
    ).toStrictEqual({
      "new-session": binding("Comma", ["mod", "alt"]),
      "open-settings": null,
    });
  });

  test("A customization keeps the keys the other Shortcut moved off", () => {
    expect(
      normalizeShortcutOverrides({
        "new-session": binding("Comma", ["mod", "alt"]),
        "open-settings": binding("KeyK", ["alt"]),
      })
    ).toStrictEqual({
      "new-session": binding("Comma", ["mod", "alt"]),
      "open-settings": binding("KeyK", ["alt"]),
    });
  });

  test("A customization that presses another Shortcut's default keys is dropped", () => {
    expect(
      normalizeShortcutOverrides({
        "new-session": binding("Comma", ["mod", "alt"]),
      })
    ).toStrictEqual({});
  });

  test("A binding that presses the default keys is not stored", () => {
    expect(
      normalizeShortcutOverrides({
        "new-session": binding("KeyN", ["mod", "alt"]),
      })
    ).toStrictEqual({});
  });

  test("Modifiers are stored in canonical order, and a read is idempotent", () => {
    const normalized = normalizeShortcutOverrides({
      "new-session": { key: "KeyK", modifiers: ["shift", "alt", "mod"] },
    });

    expect(normalized).toStrictEqual({
      "new-session": binding("KeyK", ["mod", "alt", "shift"]),
    });
    expect(normalizeShortcutOverrides(normalized)).toStrictEqual(normalized);
  });
});

describe("Display", () => {
  test("macOS uses symbols, and Windows and Linux use words", () => {
    expect(formatShortcut(binding("KeyN", ["mod"]), "mac")).toBe("⌘N");
    expect(formatShortcut(binding("KeyN", ["mod"]), "other")).toBe("Ctrl+N");
  });

  test("The comma key shows a comma", () => {
    expect(formatShortcut(binding("Comma", ["mod"]), "mac")).toBe("⌘,");
    expect(formatShortcut(binding("Comma", ["mod"]), "other")).toBe("Ctrl+,");
  });

  test("The defaults show Alt and Mod together", () => {
    expect(formatShortcut(binding("KeyN", ["mod", "alt"]), "mac")).toBe("⌥⌘N");
    expect(formatShortcut(binding("KeyN", ["mod", "alt"]), "other")).toBe(
      "Ctrl+Alt+N"
    );
    expect(formatShortcut(binding("Comma", ["mod", "alt"]), "mac")).toBe("⌥⌘,");
    expect(formatShortcut(binding("Comma", ["mod", "alt"]), "other")).toBe(
      "Ctrl+Alt+,"
    );
  });

  test("Several modifiers follow the platform order", () => {
    expect(
      formatShortcut(binding("KeyK", ["alt", "shift", "mod"]), "mac")
    ).toBe("⌥⇧⌘K");
  });
});

describe("Write validation", () => {
  test("The default value passes the check", () => {
    expect(shortcutOverridesSchema.parse({})).toStrictEqual({});
  });

  test("An unknown id, a reserved combination, and a conflict are refused on write", () => {
    expect(
      shortcutOverridesSchema.safeParse({
        "unknown-action": binding("KeyN", ["mod"]),
      }).success
    ).toBeFalsy();
    expect(
      shortcutOverridesSchema.safeParse({
        "new-session": binding("KeyC", ["mod"]),
      }).success
    ).toBeFalsy();
    expect(
      shortcutOverridesSchema.safeParse({
        "open-settings": binding("KeyN", ["mod", "alt"]),
      }).success
    ).toBeFalsy();
  });
});
