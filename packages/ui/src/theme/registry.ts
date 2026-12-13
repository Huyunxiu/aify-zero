/**
 * Theme registry: metadata for every shipped declarative CSS theme.
 *
 * Each theme lives in its own CSS file under `packages/ui/src/theme/themes/` and
 * declares `--aify-*` Theme Tokens. Single-mode themes lock the active mode while
 * selected without erasing the reader's stored mode preference.
 */

/** Which mode a theme supports. */
export type Mode = "light" | "dark";

/** Supported syntax theme names for chat and tool code blocks. */
export type CodeSyntaxTheme = "github-light" | "github-dark";

/** Supported syntax theme names for file and diff views. */
export type DiffSyntaxTheme = "pierre-light" | "pierre-dark";

/** Code and diff syntax theme names for a theme in one mode. */
export type SyntaxThemeSpec = {
  readonly code: CodeSyntaxTheme;
  readonly diff: DiffSyntaxTheme;
};

/** Metadata for one shipped theme. */
export type ThemeMeta = {
  readonly modes: readonly Mode[];
  readonly cssFile: string;
  /**
   * Optional syntax mapping for a theme that supplies its own code colors.
   * No shipped theme overrides the defaults; an external theme may.
   */
  readonly syntax?: Partial<Readonly<Record<Mode, SyntaxThemeSpec>>>;
};

/** Attribute written on `document.documentElement` for non-default themes. */
export const THEME_ATTR = "data-theme";

export const THEMES = {
  system: {
    modes: ["light", "dark"],
    cssFile: "system.css",
  },
  slate: {
    modes: ["dark"],
    cssFile: "slate.css",
  },
  cinder: {
    modes: ["dark"],
    cssFile: "cinder.css",
  },
  frost: {
    modes: ["light"],
    cssFile: "frost.css",
  },
  paper: {
    modes: ["light"],
    cssFile: "paper.css",
  },
} as const satisfies Record<string, ThemeMeta>;

/** The identifier of a shipped theme. */
export type ThemeId = keyof typeof THEMES;

/** Default theme applied on `:root` when no `data-theme` attribute is present. */
export const DEFAULT_THEME_ID: ThemeId = "system";

/** Default syntax themes shared across modes. */
export const DEFAULT_SYNTAX_THEMES: Readonly<Record<Mode, SyntaxThemeSpec>> = {
  light: { code: "github-light", diff: "pierre-light" },
  dark: { code: "github-dark", diff: "pierre-dark" },
};

/** Every shipped theme identifier. */
export const themeIds = (): readonly ThemeId[] =>
  Object.keys(THEMES) as ThemeId[];

/** Whether a stored or external string names a shipped theme. */
export const isThemeId = (value: string | null): value is ThemeId =>
  value !== null && Object.hasOwn(THEMES, value);

/** Supported modes for a shipped theme. */
export const themeModes = (id: ThemeId): readonly Mode[] => THEMES[id].modes;

/**
 * The sole mode when a theme locks the interface to one mode, or null when
 * both light and dark modes remain selectable.
 */
export const lockedThemeMode = (id: ThemeId): Mode | null => {
  const modes = themeModes(id);
  return modes.length === 1 ? (modes[0] ?? null) : null;
};

/** Code and diff syntax theme names for a shipped theme. */
export const themeSyntaxThemes = (
  id: ThemeId
): Readonly<Record<Mode, SyntaxThemeSpec>> => {
  const meta: ThemeMeta = THEMES[id];
  const locked = lockedThemeMode(id);
  if (locked !== null) {
    const solo = meta.syntax?.[locked] ?? DEFAULT_SYNTAX_THEMES[locked];
    return { light: solo, dark: solo };
  }
  return {
    light: meta.syntax?.light ?? DEFAULT_SYNTAX_THEMES.light,
    dark: meta.syntax?.dark ?? DEFAULT_SYNTAX_THEMES.dark,
  };
};
