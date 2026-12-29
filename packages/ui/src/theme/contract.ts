/**
 * The public CSS custom property contract for declarative themes.
 *
 * Every theme defines the `--aify-*` Theme Tokens listed here; `globals.css` bridges them
 * into Tailwind v4 and shadcn variables so components stay decoupled from specific
 * themes or primitive libraries.
 */

/** Suffixes for `--aify-*` color tokens mapped 1:1 to shadcn/Tailwind roles. */
export const COLOR_TOKEN_MAP = [
  ["extreme", "bg-extreme"],
  ["background", "bg-page"],
  ["foreground", "text-primary"],
  ["card", "bg-card"],
  ["card-foreground", "text-card"],
  ["popover", "bg-popover"],
  ["popover-foreground", "text-popover"],
  ["primary", "brand"],
  ["primary-foreground", "text-on-brand"],
  ["secondary", "bg-secondary"],
  ["secondary-foreground", "text-secondary"],
  ["muted", "bg-muted"],
  ["muted-foreground", "text-muted"],
  ["accent", "hover-wash"],
  ["accent-foreground", "text-hover"],
  ["destructive", "status-destructive"],
  ["destructive-foreground", "text-on-destructive"],
  ["border", "border"],
  ["border-strong", "border-strong"],
  ["input", "border-input"],
  ["ring", "focus-ring"],
  ["chart-1", "chart-1"],
  ["chart-2", "chart-2"],
  ["chart-3", "chart-3"],
  ["chart-4", "chart-4"],
  ["chart-5", "chart-5"],
  ["chart-6", "chart-6"],
  ["sidebar", "bg-sidebar"],
  ["sidebar-foreground", "text-sidebar"],
  ["sidebar-primary", "sidebar-brand"],
  ["sidebar-primary-foreground", "text-on-sidebar-brand"],
  ["sidebar-accent", "bg-sidebar-active"],
  ["sidebar-accent-foreground", "text-sidebar-active"],
  ["sidebar-border", "border-sidebar"],
  ["sidebar-ring", "focus-ring-sidebar"],
  ["warning", "status-warning"],
  ["warning-foreground", "text-on-warning"],
  ["info", "status-info"],
  ["info-foreground", "text-on-info"],
  ["success", "status-success"],
  ["success-foreground", "text-on-success"],
] as const;

export const COLOR_TOKENS = COLOR_TOKEN_MAP.map(([, aify]) => aify);

export type ColorTokenSuffix = (typeof COLOR_TOKEN_MAP)[number][1];

/** Suffixes for `--aify-*` elevation shadows mapped to Tailwind `--shadow-*`. */
export const SHADOW_TOKENS = [
  "shadow-2xs",
  "shadow-xs",
  "shadow-sm",
  "shadow-md",
  "shadow-lg",
  "shadow-xl",
  "shadow-2xl",
] as const;

export type ShadowTokenSuffix = (typeof SHADOW_TOKENS)[number];

/** Suffixes for `--aify-*` surface geometry, optics, and scrollbar tokens. */
export const SURFACE_TOKENS = [
  "radius",
  "border-width",
  "surface-blur",
  "scrollbar-thumb",
  "scrollbar-thumb-hover",
  "scrollbar-thumb-active",
] as const;

export type SurfaceTokenSuffix = (typeof SURFACE_TOKENS)[number];

/** Suffixes for `--aify-*` typography tokens. */
export const TYPE_TOKENS = ["font-sans", "font-mono"] as const;

export type TypeTokenSuffix = (typeof TYPE_TOKENS)[number];

/** Suffixes for `--aify-*` density tokens. */
export const DENSITY_TOKENS = ["density"] as const;

export type DensityTokenSuffix = (typeof DENSITY_TOKENS)[number];

/** ANSI terminal color indices (0 through 15). */
export const TERMINAL_COLOR_INDICES = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
] as const;

export type TerminalColorIndex = (typeof TERMINAL_COLOR_INDICES)[number];

export const TERMINAL_TOKENS = TERMINAL_COLOR_INDICES.map(
  (index) => `terminal-${index}` as const
);

/** All `--aify-*` custom property names (without `--`) every theme mode block must declare. */
export const REQUIRED_THEME_TOKENS: readonly string[] = [
  ...COLOR_TOKENS.map((suffix) => `aify-${suffix}`),
  ...SHADOW_TOKENS.map((suffix) => `aify-${suffix}`),
  ...SURFACE_TOKENS.map((suffix) => `aify-${suffix}`),
  ...TYPE_TOKENS.map((suffix) => `aify-${suffix}`),
  ...DENSITY_TOKENS.map((suffix) => `aify-${suffix}`),
  ...TERMINAL_TOKENS.map((suffix) => `aify-${suffix}`),
];

/** Pairs of `[shadcnVarName, aifyVarName]` (without leading `--`) bridged in `globals.css`. */
export const SHADCN_TOKEN_BRIDGE: readonly (readonly [string, string])[] = [
  ...COLOR_TOKEN_MAP.map(([shadcn, aify]) => [shadcn, `aify-${aify}`] as const),
  ["radius", "aify-radius"],
  ["font-sans", "aify-font-sans"],
  ["font-mono", "aify-font-mono"],
];

/** Stable `data-part` semantic region names exposed for themes and future snippets. */
export const UI_PARTS = [
  "sidebar",
  "popover",
  "dialog",
  "dialog-backdrop",
  "menu",
  "composer",
  "session-panel",
  "transcript",
  "setting-group",
  "code-block",
] as const;

export type UiPart = (typeof UI_PARTS)[number];
