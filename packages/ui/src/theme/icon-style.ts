/**
 * The Icon Styles that the interface can use for its icons.
 *
 * `line` is the default. The other values change the ink, not the geometry, so
 * one icon map serves every Icon Style.
 */
export const ICON_STYLES = ["line", "line-duo", "solid", "solid-tint"] as const;

/** The Icon Style that the icon wrapper passes to the Kubai line package. */
export type IconStyle = (typeof ICON_STYLES)[number];

/** The Icon Style that a new install uses. */
export const DEFAULT_ICON_STYLE: IconStyle = "line";

/** Whether a stored or external string names a shipped icon style. */
export const isIconStyle = (value: string | null): value is IconStyle =>
  value !== null && (ICON_STYLES as readonly string[]).includes(value);
