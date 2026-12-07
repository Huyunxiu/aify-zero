import type {
  ShortcutBinding,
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
 * web browser keeps some combinations, and no page can prevent them. Such a
 * Shortcut must not show its keys and must not listen.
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
