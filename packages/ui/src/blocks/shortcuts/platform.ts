import type { ShortcutPlatform } from "@workspace/shared/shortcut";

const MAC_PLATFORM = /mac|iphone|ipad|ipod/iu;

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

  return MAC_PLATFORM.test(platform) ? "mac" : "other";
}
