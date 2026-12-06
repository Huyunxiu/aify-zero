import { describe, expect, test } from "vitest";

import {
  DEFAULT_SHORTCUT_OVERRIDES,
  findResolvedConflict,
  formatShortcut,
  formatShortcutParts,
  normalizeShortcutOverrides,
  recordShortcut,
  resetShortcut,
  resolveShortcut,
  shortcutIdForEvent,
  shortcutOverridesSchema,
  shortcutsConflict,
} from "../src/shortcut";
import type {
  ShortcutBinding,
  ShortcutEvent,
  ShortcutOverrides,
} from "../src/shortcut";

/** One keystroke. A DOM `KeyboardEvent` carries the same fields. */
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

describe("平台修饰键", () => {
  test("⌘N 在 macOS 上新建会话，Ctrl+N 在 Windows 和 Linux 上新建会话", () => {
    expect(
      shortcutIdForEvent(
        press("KeyN", { metaKey: true }),
        DEFAULT_SHORTCUT_OVERRIDES,
        "mac"
      )
    ).toBe("new-session");
    expect(
      shortcutIdForEvent(
        press("KeyN", { ctrlKey: true }),
        DEFAULT_SHORTCUT_OVERRIDES,
        "other"
      )
    ).toBe("new-session");
    expect(
      shortcutIdForEvent(
        press("KeyN", { metaKey: true }),
        DEFAULT_SHORTCUT_OVERRIDES,
        "other"
      )
    ).toBeNull();
  });

  test("⌘, 和 Ctrl+, 打开设置", () => {
    expect(
      shortcutIdForEvent(
        press("Comma", { metaKey: true }),
        DEFAULT_SHORTCUT_OVERRIDES,
        "mac"
      )
    ).toBe("open-settings");
    expect(
      shortcutIdForEvent(
        press("Comma", { ctrlKey: true }),
        DEFAULT_SHORTCUT_OVERRIDES,
        "other"
      )
    ).toBe("open-settings");
  });

  test("macOS 的 ⌃ 与 ⌘ 是不同的修饰键", () => {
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

  test("macOS 录的 ⌃ 在 Windows 和 Linux 上是 Ctrl", () => {
    const overrides: ShortcutOverrides = {
      "new-session": binding("KeyN", ["ctrl"]),
    };

    expect(
      shortcutIdForEvent(press("KeyN", { ctrlKey: true }), overrides, "other")
    ).toBe("new-session");
  });

  test("输入法正在组字时不触发", () => {
    expect(
      shortcutIdForEvent(
        press("KeyN", { isComposing: true, metaKey: true }),
        DEFAULT_SHORTCUT_OVERRIDES,
        "mac"
      )
    ).toBeNull();
  });

  test("按住不放产生的重复事件不触发", () => {
    expect(
      shortcutIdForEvent(
        press("KeyN", { metaKey: true, repeat: true }),
        DEFAULT_SHORTCUT_OVERRIDES,
        "mac"
      )
    ).toBeNull();
  });
});

describe("稀疏覆盖", () => {
  test("没有覆盖时用内置默认值", () => {
    expect(resolveShortcut("new-session", {})).toStrictEqual(
      binding("KeyN", ["mod"])
    );
  });

  test("清空的快捷键不再监听", () => {
    const overrides: ShortcutOverrides = { "new-session": null };

    expect(resolveShortcut("new-session", overrides)).toBeNull();
    expect(
      shortcutIdForEvent(press("KeyN", { ctrlKey: true }), overrides, "other")
    ).toBeNull();
  });

  test("重置一个快捷键只丢掉这一条自定义", () => {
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

  test("重置没有自定义的快捷键时结果不变", () => {
    expect(resetShortcut("new-session", {})).toStrictEqual({});
  });

  test("自定义绑定替换默认值，另一个快捷键保持默认", () => {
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
      shortcutIdForEvent(press("KeyN", { metaKey: true }), overrides, "mac")
    ).toBeNull();
    expect(
      shortcutIdForEvent(press("Comma", { metaKey: true }), overrides, "mac")
    ).toBe("open-settings");
  });
});

describe("录制", () => {
  const context = {
    id: "new-session",
    overrides: DEFAULT_SHORTCUT_OVERRIDES,
  } as const;

  test("⌘N 录成逻辑修饰键 mod，和平台无关", () => {
    expect(
      recordShortcut(press("KeyN", { metaKey: true }), "mac", context)
    ).toStrictEqual({
      binding: binding("KeyN", ["mod"]),
      status: "recorded",
    });
  });

  test("只按修饰键时继续等待", () => {
    expect(
      recordShortcut(press("MetaLeft", { metaKey: true }), "mac", context)
    ).toStrictEqual({ status: "pending" });
  });

  test("没有 Mod、Alt 或 Ctrl 的组合被拒绝", () => {
    expect(recordShortcut(press("KeyN"), "mac", context)).toStrictEqual({
      problem: "modifier-required",
      status: "rejected",
    });
    expect(
      recordShortcut(press("KeyN", { shiftKey: true }), "mac", context)
    ).toStrictEqual({ problem: "modifier-required", status: "rejected" });
  });

  test("⌘ 和 ⌃ 不能同时使用", () => {
    expect(
      recordShortcut(
        press("KeyN", { ctrlKey: true, metaKey: true }),
        "mac",
        context
      )
    ).toStrictEqual({ problem: "mod-and-ctrl", status: "rejected" });
  });

  test("系统、编辑器和侧边栏的组合是保留的", () => {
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

  test("Windows 和 Linux 上会变成 Ctrl+C 的 ⌃C 也是保留的", () => {
    expect(
      recordShortcut(press("KeyC", { ctrlKey: true }), "mac", context)
    ).toStrictEqual({ problem: "reserved", status: "rejected" });
  });

  test("不能使用的键被拒绝", () => {
    expect(
      recordShortcut(press("ArrowUp", { metaKey: true }), "mac", context)
    ).toStrictEqual({ problem: "unsupported-key", status: "rejected" });
  });

  test("与另一个快捷键冲突时说出是哪一个", () => {
    expect(
      recordShortcut(press("KeyN", { ctrlKey: true }), "mac", {
        id: "open-settings",
        overrides: DEFAULT_SHORTCUT_OVERRIDES,
      })
    ).toStrictEqual({
      conflictId: "new-session",
      problem: "conflict",
      status: "rejected",
    });
  });

  test("重新录制同一个快捷键不算冲突", () => {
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

describe("冲突", () => {
  test("不同平台的换算后相同就是冲突", () => {
    expect(
      shortcutsConflict(binding("KeyN", ["mod"]), binding("KeyN", ["ctrl"]))
    ).toBeTruthy();
  });

  test("不同键或不同修饰键不是冲突", () => {
    expect(
      shortcutsConflict(binding("KeyN", ["mod"]), binding("KeyN", ["alt"]))
    ).toBeFalsy();
    expect(
      shortcutsConflict(binding("KeyN", ["mod"]), binding("KeyM", ["mod"]))
    ).toBeFalsy();
  });

  test("两个快捷键都落到同一个键时指出这一对", () => {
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
});

describe("归一化", () => {
  test("不是对象时得到空覆盖", () => {
    expect(normalizeShortcutOverrides()).toStrictEqual({});
    expect(normalizeShortcutOverrides("nope")).toStrictEqual({});
  });

  test("丢掉未知的快捷键 id", () => {
    expect(
      normalizeShortcutOverrides({
        "unknown-action": binding("KeyN", ["mod"]),
      })
    ).toStrictEqual({});
  });

  test("丢掉形状错误的条目，保留可用的条目", () => {
    expect(
      normalizeShortcutOverrides({
        "new-session": { key: 7, modifiers: ["mod"] },
        "open-settings": binding("KeyK", ["alt"]),
      })
    ).toStrictEqual({ "open-settings": binding("KeyK", ["alt"]) });
  });

  test("丢掉保留的组合", () => {
    expect(
      normalizeShortcutOverrides({ "new-session": binding("KeyC", ["mod"]) })
    ).toStrictEqual({});
  });

  test("清空的条目保留为 null", () => {
    expect(normalizeShortcutOverrides({ "new-session": null })).toStrictEqual({
      "new-session": null,
    });
  });

  test("冲突时先留下的赢，后一条退回默认值", () => {
    expect(
      normalizeShortcutOverrides({
        "new-session": binding("KeyJ", ["mod"]),
        "open-settings": binding("KeyJ", ["mod"]),
      })
    ).toStrictEqual({ "new-session": binding("KeyJ", ["mod"]) });
  });

  test("修饰键按固定顺序存放，读法幂等", () => {
    const normalized = normalizeShortcutOverrides({
      "new-session": { key: "KeyK", modifiers: ["shift", "alt", "mod"] },
    });

    expect(normalized).toStrictEqual({
      "new-session": binding("KeyK", ["mod", "alt", "shift"]),
    });
    expect(normalizeShortcutOverrides(normalized)).toStrictEqual(normalized);
  });
});

describe("显示", () => {
  test("macOS 用符号，Windows 和 Linux 用文字", () => {
    expect(formatShortcutParts(binding("KeyN", ["mod"]), "mac")).toStrictEqual([
      "⌘",
      "N",
    ]);
    expect(
      formatShortcutParts(binding("KeyN", ["mod"]), "other")
    ).toStrictEqual(["Ctrl", "N"]);
  });

  test("逗号键显示成逗号", () => {
    expect(formatShortcut(binding("Comma", ["mod"]), "mac")).toBe("⌘ ,");
    expect(formatShortcut(binding("Comma", ["mod"]), "other")).toBe("Ctrl ,");
  });

  test("多个修饰键按平台顺序排列", () => {
    expect(
      formatShortcutParts(binding("KeyK", ["alt", "shift", "mod"]), "mac")
    ).toStrictEqual(["⌥", "⇧", "⌘", "K"]);
  });
});

describe("存储形状", () => {
  test("默认值通过校验", () => {
    expect(shortcutOverridesSchema.parse({})).toStrictEqual({});
  });

  test("未知 id、保留组合和冲突的写入被拒绝", () => {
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
        "open-settings": binding("KeyN", ["ctrl"]),
      }).success
    ).toBeFalsy();
  });
});
