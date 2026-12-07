import type { ShortcutPlatform } from "@workspace/shared/shortcut";

/**
 * The names that mean macOS.
 *
 * The desktop bridge reports Node's `process.platform`, which is `darwin`. A
 * browser reports `navigator.platform`, which is `MacIntel`. Both are checked:
 * a name that matches neither is not a mac.
 */
const MAC_PLATFORM = /^(?:darwin|mac|ipad|iphone|ipod)/iu;

/** Whether one platform name from the shell or the navigator is macOS. */
export function isMacPlatformName(name: string): boolean {
  return MAC_PLATFORM.test(name);
}

/**
 * Which modifier family this window belongs to.
 *
 * The desktop shell names its platform before the document loads. A browser
 * session has no bridge, so the navigator answers instead.
 */
export function detectShortcutPlatform(): ShortcutPlatform {
  if (typeof window === "undefined") {
    return "other";
  }

  const platform =
    window.aifyDesktop?.platform ?? navigator.platform ?? navigator.userAgent;

  return isMacPlatformName(platform) ? "mac" : "other";
}
