import { LOCAL_STORAGE_KEYS } from "@workspace/shared/constants";
import {
  BOT_AVATAR_STYLES,
  botAvatarStyleFrom,
} from "@workspace/ui/lib/bot-avatar-style";
import type { BotAvatarStyle } from "@workspace/ui/lib/bot-avatar-style";
import type { CustomPaletteInput, PaletteChoice } from "@workspace/ui/theme";
import {
  CUSTOM_PALETTE,
  CUSTOM_STYLE_ID,
  customPaletteDefaults,
  customPaletteMode,
  isPaletteChoice,
  lockedPaletteMode,
  normalizeCustomPalette,
  PALETTE_CLASS_PREFIX,
  paletteChoiceClass,
  paletteChoiceNames,
  parseCustomPalette,
  renderCustomThemeSheet,
  serializeCustomPalette,
  SHIPPING_PALETTE,
} from "@workspace/ui/theme";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

type Theme = "dark" | "light" | "system";
type ResolvedTheme = "dark" | "light";

type ThemeProviderProps = {
  children: React.ReactNode;
  defaultTheme?: Theme;
  storageKey?: string;
  disableTransitionOnChange?: boolean;
};

type ThemeProviderState = {
  theme: Theme;
  themes: readonly Theme[];
  setTheme: (theme: Theme) => void;
  /** Resolved light or dark mode written onto `html`. */
  resolvedTheme: ResolvedTheme;
  /** Active palette choice; names a `.palette-<name>` block or runtime `custom`. */
  palette: PaletteChoice;
  palettes: readonly PaletteChoice[];
  setPalette: (palette: PaletteChoice) => void;
  /** Active custom palette inputs; effective while `palette === "custom"`. */
  customPalette: CustomPaletteInput;
  setCustomPalette: (next: CustomPaletteInput) => void;
  resetCustomPalette: () => void;
  /** The generated face a Bot without an uploaded image shows. */
  botAvatarStyle: BotAvatarStyle;
  botAvatarStyles: readonly BotAvatarStyle[];
  setBotAvatarStyle: (style: BotAvatarStyle) => void;
};

const COLOR_SCHEME_QUERY = "(prefers-color-scheme: dark)";
const THEME_VALUES = ["dark", "light", "system"] as const;

const ThemeProviderContext = createContext<ThemeProviderState | undefined>(
  undefined
);

function isTheme(value: string | null): value is Theme {
  if (value === null) {
    return false;
  }

  return THEME_VALUES.includes(value as Theme);
}

function getSystemTheme(): ResolvedTheme {
  if (window.matchMedia(COLOR_SCHEME_QUERY).matches) {
    return "dark";
  }

  return "light";
}

function resolveMode(
  nextPalette: PaletteChoice,
  nextTheme: Theme,
  nextCustom: CustomPaletteInput
): ResolvedTheme {
  if (nextPalette === CUSTOM_PALETTE) {
    return customPaletteMode(nextCustom);
  }
  const locked = lockedPaletteMode(nextPalette);
  if (locked !== null) {
    return locked;
  }

  return nextTheme === "system" ? getSystemTheme() : nextTheme;
}

function writeCustomStylesheet(input: CustomPaletteInput): string {
  const css = renderCustomThemeSheet(input);
  let style = document.querySelector(`#${CUSTOM_STYLE_ID}`);
  if (style === null) {
    style = document.createElement("style");
    style.id = CUSTOM_STYLE_ID;
    document.head.append(style);
  }
  if (style.textContent !== css) {
    style.textContent = css;
  }
  return css;
}

function removeCustomStylesheet() {
  document.querySelector(`#${CUSTOM_STYLE_ID}`)?.remove();
}

function disableTransitionsTemporarily() {
  const style = document.createElement("style");
  style.append(
    document.createTextNode(
      "*,*::before,*::after{-webkit-transition:none!important;transition:none!important}"
    )
  );
  document.head.append(style);

  return () => {
    window.getComputedStyle(document.body);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        style.remove();
      });
    });
  };
}

function themeSignature(
  nextPalette: PaletteChoice,
  nextResolved: ResolvedTheme,
  nextCustom: CustomPaletteInput
): string {
  if (nextPalette !== CUSTOM_PALETTE) {
    return `${nextPalette}:${nextResolved}`;
  }
  return `${nextPalette}:${nextResolved}:${nextCustom.background}:${nextCustom.accent}:${nextCustom.contrast}`;
}

export function ThemeProvider({
  children,
  defaultTheme = "system",
  storageKey = LOCAL_STORAGE_KEYS.THEME,
  disableTransitionOnChange = true,
  ...props
}: ThemeProviderProps) {
  const [theme, setThemeState] = useState<Theme>(() => {
    const storedTheme = localStorage.getItem(storageKey);
    if (isTheme(storedTheme)) {
      return storedTheme;
    }

    return defaultTheme;
  });

  const [palette, setPaletteState] = useState<PaletteChoice>(() => {
    const storedPalette = localStorage.getItem(LOCAL_STORAGE_KEYS.PALETTE);

    return isPaletteChoice(storedPalette) ? storedPalette : SHIPPING_PALETTE;
  });

  const [customPalette, setCustomPaletteState] = useState<CustomPaletteInput>(
    () => {
      const storedCustom = parseCustomPalette(
        localStorage.getItem(LOCAL_STORAGE_KEYS.CUSTOM_PALETTE)
      );
      if (storedCustom !== null) {
        return storedCustom;
      }
      const storedTheme = localStorage.getItem(storageKey);
      const initialTheme = isTheme(storedTheme) ? storedTheme : defaultTheme;
      const initialMode =
        initialTheme === "system" ? getSystemTheme() : initialTheme;
      return customPaletteDefaults(initialMode);
    }
  );

  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() =>
    resolveMode(palette, theme, customPalette)
  );

  const [botAvatarStyle, setBotAvatarStyleState] = useState<BotAvatarStyle>(
    () =>
      botAvatarStyleFrom(
        localStorage.getItem(LOCAL_STORAGE_KEYS.BOT_AVATAR_STYLE)
      )
  );

  const lastAppliedRef = useRef<string | null>(null);

  const applyDocumentTheme = useCallback(
    (
      nextPalette: PaletteChoice,
      nextTheme: Theme,
      nextCustom: CustomPaletteInput,
      suppressTransitions: boolean
    ) => {
      const nextResolved = resolveMode(nextPalette, nextTheme, nextCustom);
      const signature = themeSignature(nextPalette, nextResolved, nextCustom);
      if (lastAppliedRef.current === signature) {
        return;
      }
      lastAppliedRef.current = signature;

      const restoreTransitions =
        suppressTransitions && disableTransitionOnChange
          ? disableTransitionsTemporarily()
          : null;
      const root = document.documentElement;

      // Clear by prefix so a removed palette name cannot leave a stale class behind.
      const stale = root.className
        .split(" ")
        .filter((name) => name.startsWith(PALETTE_CLASS_PREFIX));
      root.classList.remove(...stale, "light", "dark");

      const nextClass = paletteChoiceClass(nextPalette);
      if (nextClass !== null) {
        root.classList.add(nextClass);
      }
      root.classList.add(nextResolved);

      if (nextPalette === CUSTOM_PALETTE) {
        const css = writeCustomStylesheet(nextCustom);
        localStorage.setItem(LOCAL_STORAGE_KEYS.CUSTOM_PALETTE_CSS, css);
      } else {
        removeCustomStylesheet();
      }

      setResolvedTheme(nextResolved);

      if (restoreTransitions) {
        restoreTransitions();
      }
    },
    [disableTransitionOnChange]
  );

  const setPalette = useCallback(
    (nextPalette: PaletteChoice) => {
      let effectiveCustom = customPalette;
      if (nextPalette === CUSTOM_PALETTE) {
        const storedCustom = parseCustomPalette(
          localStorage.getItem(LOCAL_STORAGE_KEYS.CUSTOM_PALETTE)
        );
        if (storedCustom === null) {
          effectiveCustom = customPaletteDefaults(
            resolveMode(palette, theme, customPalette)
          );
          localStorage.setItem(
            LOCAL_STORAGE_KEYS.CUSTOM_PALETTE,
            serializeCustomPalette(effectiveCustom)
          );
          setCustomPaletteState(effectiveCustom);
        } else {
          effectiveCustom = storedCustom;
        }
      }

      // Apply before painting and before the state update so mode/palette switch atomically.
      applyDocumentTheme(nextPalette, theme, effectiveCustom, true);
      localStorage.setItem(LOCAL_STORAGE_KEYS.PALETTE, nextPalette);
      setPaletteState(nextPalette);
    },
    [applyDocumentTheme, customPalette, palette, theme]
  );

  const setTheme = useCallback(
    (nextTheme: Theme) => {
      localStorage.setItem(storageKey, nextTheme);
      if (lockedPaletteMode(palette) === null && palette !== CUSTOM_PALETTE) {
        applyDocumentTheme(palette, nextTheme, customPalette, true);
      }
      setThemeState(nextTheme);
    },
    [applyDocumentTheme, customPalette, palette, storageKey]
  );

  const setCustomPalette = useCallback(
    (nextInput: CustomPaletteInput) => {
      const next = normalizeCustomPalette(nextInput, customPalette);
      const modeFlipped =
        customPaletteMode(next) !== customPaletteMode(customPalette);

      localStorage.setItem(
        LOCAL_STORAGE_KEYS.CUSTOM_PALETTE,
        serializeCustomPalette(next)
      );
      if (palette === CUSTOM_PALETTE) {
        applyDocumentTheme(CUSTOM_PALETTE, theme, next, modeFlipped);
      }
      setCustomPaletteState(next);
    },
    [applyDocumentTheme, customPalette, palette, theme]
  );

  const resetCustomPalette = useCallback(() => {
    setCustomPalette(customPaletteDefaults(customPaletteMode(customPalette)));
  }, [customPalette, setCustomPalette]);

  const setBotAvatarStyle = useCallback((next: BotAvatarStyle) => {
    localStorage.setItem(LOCAL_STORAGE_KEYS.BOT_AVATAR_STYLE, next);
    setBotAvatarStyleState(next);
  }, []);

  useEffect(() => {
    applyDocumentTheme(palette, theme, customPalette, false);

    if (
      palette === CUSTOM_PALETTE ||
      lockedPaletteMode(palette) !== null ||
      theme !== "system"
    ) {
      return;
    }

    const mediaQuery = window.matchMedia(COLOR_SCHEME_QUERY);
    const handleChange = () => {
      // Force re-application when OS color scheme flips while theme is "system".
      lastAppliedRef.current = null;
      applyDocumentTheme(palette, "system", customPalette, true);
    };

    mediaQuery.addEventListener("change", handleChange);

    // oxlint-disable-next-line typescript/consistent-return
    return () => {
      mediaQuery.removeEventListener("change", handleChange);
    };
  }, [applyDocumentTheme, customPalette, palette, theme]);

  useEffect(() => {
    const handleStorageChange = (event: StorageEvent) => {
      if (event.storageArea !== localStorage) {
        return;
      }

      if (event.key === storageKey) {
        setThemeState(isTheme(event.newValue) ? event.newValue : defaultTheme);
        return;
      }

      if (event.key === LOCAL_STORAGE_KEYS.PALETTE) {
        setPaletteState(
          isPaletteChoice(event.newValue) ? event.newValue : SHIPPING_PALETTE
        );
        return;
      }

      if (event.key === LOCAL_STORAGE_KEYS.CUSTOM_PALETTE) {
        const nextCustom = parseCustomPalette(event.newValue);
        if (nextCustom !== null) {
          setCustomPaletteState(nextCustom);
        }
        return;
      }

      if (event.key === LOCAL_STORAGE_KEYS.BOT_AVATAR_STYLE) {
        setBotAvatarStyleState(botAvatarStyleFrom(event.newValue));
      }
    };

    window.addEventListener("storage", handleStorageChange);

    return () => {
      window.removeEventListener("storage", handleStorageChange);
    };
  }, [defaultTheme, storageKey]);

  const palettes = useMemo(() => paletteChoiceNames(), []);

  const value = useMemo(
    () => ({
      botAvatarStyle,
      botAvatarStyles: BOT_AVATAR_STYLES,
      customPalette,
      palette,
      palettes,
      resetCustomPalette,
      resolvedTheme,
      setBotAvatarStyle,
      setCustomPalette,
      setPalette,
      setTheme,
      theme,
      themes: THEME_VALUES,
    }),
    [
      botAvatarStyle,
      customPalette,
      palette,
      palettes,
      resetCustomPalette,
      resolvedTheme,
      setBotAvatarStyle,
      setCustomPalette,
      setPalette,
      setTheme,
      theme,
    ]
  );

  return (
    <ThemeProviderContext.Provider {...props} value={value}>
      {children}
    </ThemeProviderContext.Provider>
  );
}

export const useOptionalTheme = () => useContext(ThemeProviderContext);

export const useTheme = () => {
  const context = useContext(ThemeProviderContext);

  if (context === undefined) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }

  return context;
};
