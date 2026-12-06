/**
 * The generated face a Bot shows when it has no uploaded image.
 *
 * Both styles draw from the stable `botId` alone, so a new name never changes a face.
 */
export type BotAvatarStyle = "facehash" | "oreo";

/** In display order, for the Appearance Settings row. */
export const BOT_AVATAR_STYLES: readonly BotAvatarStyle[] = [
  "facehash",
  "oreo",
];

/** A fresh install shows `facehash`: it is quiet and needs no palette choice. */
export const DEFAULT_BOT_AVATAR_STYLE: BotAvatarStyle = "facehash";

/** The style a stored value names; a missing or unknown value falls back to the default. */
export function botAvatarStyleFrom(value: string | null): BotAvatarStyle {
  return (
    BOT_AVATAR_STYLES.find((style) => style === value) ??
    DEFAULT_BOT_AVATAR_STYLE
  );
}
