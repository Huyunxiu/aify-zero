import { resolveShortcut, SHORTCUT_IDS } from "@workspace/shared/shortcut";
import type {
  ShortcutBinding,
  ShortcutOverrides,
  ShortcutPlatform,
} from "@workspace/shared/shortcut";

/**
 * Combinations that a web browser keeps for itself.
 *
 * The browser acts on these keys before the page can read them, so the page
 * cannot cancel the action. `mod` is Command on macOS and Control on the other
 * platforms. Every major browser opens a window on `Mod+N` and a tab on
 * `Mod+T`. A browser on macOS opens its own settings on `Mod+,`.
 */
const BROWSER_OWNED_BINDINGS: Readonly<
  Record<ShortcutPlatform, readonly ShortcutBinding[]>
> = {
  mac: [
    { key: "Comma", modifiers: ["mod"] },
    { key: "KeyN", modifiers: ["mod"] },
    { key: "KeyT", modifiers: ["mod"] },
  ],
  other: [
    { key: "KeyN", modifiers: ["mod"] },
    { key: "KeyT", modifiers: ["mod"] },
  ],
};

/** Whether two bindings press the same key with the same canonical modifiers. */
function isSameBinding(a: ShortcutBinding, b: ShortcutBinding): boolean {
  return (
    a.key === b.key &&
    a.modifiers.length === b.modifiers.length &&
    a.modifiers.every((modifier, index) => modifier === b.modifiers[index])
  );
}

/**
 * Whether this environment gives the combination to the page.
 *
 * The desktop shell owns its window, so every combination reaches the page. A
 * web browser keeps some combinations, and no page can prevent them.
 */
export function isShortcutAvailable(
  binding: ShortcutBinding,
  platform: ShortcutPlatform,
  desktop: boolean
): boolean {
  if (desktop) {
    return true;
  }

  return !BROWSER_OWNED_BINDINGS[platform].some((owned) =>
    isSameBinding(binding, owned)
  );
}

/**
 * The overrides that act in this environment.
 *
 * A saved binding is the reader's explicit choice. It always stays, in a
 * browser and in the desktop shell, because the same user settings reach every
 * device and a binding that a browser keeps can still act on the desktop. Only
 * a built-in default follows the browser-owned rule: in a browser, a default
 * that the browser keeps acts as if the reader cleared it.
 */
export function actingShortcutOverrides(
  overrides: ShortcutOverrides,
  platform: ShortcutPlatform,
  desktop: boolean
): ShortcutOverrides {
  const acting: ShortcutOverrides = { ...overrides };

  for (const id of SHORTCUT_IDS) {
    // A stored value is an explicit binding, or an explicit clear. Keep it.
    if (overrides[id] !== undefined) {
      continue;
    }

    const binding = resolveShortcut(id, overrides);
    if (binding !== null && !isShortcutAvailable(binding, platform, desktop)) {
      acting[id] = null;
    }
  }

  return acting;
}
