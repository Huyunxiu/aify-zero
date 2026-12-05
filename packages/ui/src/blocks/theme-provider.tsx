import { LOCAL_STORAGE_KEYS } from "@workspace/shared/constants";
import type { PaletteName } from "@workspace/ui/theme";
import {
  isPaletteName,
  PALETTE_CLASS_PREFIX,
  paletteClass,
  paletteNames,
  SHIPPING_PALETTE,
} from "@workspace/ui/theme";
import {
  createContext,
  useState,
  useCallback,
  useEffect,
  useMemo,
  useContext,
} from "react";

// import { isEditableTarget } from "@/utils/html-utils";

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
  /** `theme` 解析后的结果：选「跟随系统」时，它跟着系统偏好变。 */
  resolvedTheme: ResolvedTheme;
  /** The palette in use; it names a `.palette-<name>` block in the stylesheet. */
  palette: PaletteName;
  palettes: readonly PaletteName[];
  setPalette: (palette: PaletteName) => void;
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

  // 解析后的深浅色就是写在 `html` 上的那一个；消费方不必再去读 DOM。
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() => {
    const storedTheme = localStorage.getItem(storageKey);
    const initialTheme = isTheme(storedTheme) ? storedTheme : defaultTheme;

    return initialTheme === "system" ? getSystemTheme() : initialTheme;
  });

  const [palette, setPaletteState] = useState<PaletteName>(() => {
    const storedPalette = localStorage.getItem(LOCAL_STORAGE_KEYS.PALETTE);

    return isPaletteName(storedPalette) ? storedPalette : SHIPPING_PALETTE;
  });

  // A palette is one class on `html`. Light and dark are the other axis; both land on
  // the same element, so neither overwrites the other.
  const applyPalette = useCallback(
    (nextPalette: PaletteName) => {
      const restoreTransitions = disableTransitionOnChange
        ? disableTransitionsTemporarily()
        : null;
      const root = document.documentElement;

      // Clear by prefix, not by a known list: a stored name may have left the registry by
      // now, and it must not leave behind a class that points at no block.
      const stale = root.className
        .split(" ")
        .filter((name) => name.startsWith(PALETTE_CLASS_PREFIX));
      root.classList.remove(...stale);

      const nextClass = paletteClass(nextPalette);
      if (nextClass !== null) {
        root.classList.add(nextClass);
      }

      if (restoreTransitions) {
        restoreTransitions();
      }
    },
    [disableTransitionOnChange]
  );

  const setPalette = useCallback(
    (nextPalette: PaletteName) => {
      // Apply before painting and before the state update: waiting for the effect would
      // show one frame of the old palette.
      applyPalette(nextPalette);
      localStorage.setItem(LOCAL_STORAGE_KEYS.PALETTE, nextPalette);
      setPaletteState(nextPalette);
    },
    [applyPalette]
  );

  const setTheme = useCallback(
    (nextTheme: Theme) => {
      localStorage.setItem(storageKey, nextTheme);
      setThemeState(nextTheme);
    },
    [storageKey]
  );

  const applyTheme = useCallback(
    (nextTheme: Theme) => {
      const root = document.documentElement;
      const nextResolvedTheme =
        nextTheme === "system" ? getSystemTheme() : nextTheme;
      const restoreTransitions = disableTransitionOnChange
        ? disableTransitionsTemporarily()
        : null;

      root.classList.remove("light", "dark");
      root.classList.add(nextResolvedTheme);
      setResolvedTheme(nextResolvedTheme);

      if (restoreTransitions) {
        restoreTransitions();
      }
    },
    [disableTransitionOnChange]
  );

  useEffect(() => {
    applyTheme(theme);

    if (theme !== "system") {
      return;
    }

    const mediaQuery = window.matchMedia(COLOR_SCHEME_QUERY);
    const handleChange = () => {
      applyTheme("system");
    };

    mediaQuery.addEventListener("change", handleChange);

    // oxlint-disable-next-line typescript/consistent-return
    return () => {
      mediaQuery.removeEventListener("change", handleChange);
    };
  }, [theme, applyTheme]);

  // useEffect(() => {
  //   const handleKeyDown = (event: KeyboardEvent) => {
  //     if (event.repeat) {
  //       return;
  //     }

  //     if (event.metaKey || event.ctrlKey || event.altKey) {
  //       return;
  //     }

  //     if (isEditableTarget(event.target)) {
  //       return;
  //     }

  //     if (event.key.toLowerCase() !== "d") {
  //       return;
  //     }

  //     setThemeState((currentTheme) => {
  //       let nextTheme: Theme;
  //       if (currentTheme === "dark") {
  //         nextTheme = "light";
  //       } else if (currentTheme === "light") {
  //         nextTheme = "dark";
  //       } else {
  //         nextTheme = getSystemTheme() === "dark" ? "light" : "dark";
  //       }

  //       localStorage.setItem(storageKey, nextTheme);
  //       return nextTheme;
  //     });
  //   };

  //   window.addEventListener("keydown", handleKeyDown);

  //   return () => {
  //     window.removeEventListener("keydown", handleKeyDown);
  //   };
  // }, [storageKey]);

  useEffect(() => {
    applyPalette(palette);
  }, [palette, applyPalette]);

  useEffect(() => {
    const handleStorageChange = (event: StorageEvent) => {
      if (event.storageArea !== localStorage) {
        return;
      }

      if (event.key !== storageKey) {
        return;
      }

      if (isTheme(event.newValue)) {
        setThemeState(event.newValue);
        return;
      }

      setThemeState(defaultTheme);
    };

    window.addEventListener("storage", handleStorageChange);

    return () => {
      window.removeEventListener("storage", handleStorageChange);
    };
  }, [defaultTheme, storageKey]);

  useEffect(() => {
    const handlePaletteStorageChange = (event: StorageEvent) => {
      if (event.storageArea !== localStorage) {
        return;
      }

      if (event.key !== LOCAL_STORAGE_KEYS.PALETTE) {
        return;
      }

      setPaletteState(
        isPaletteName(event.newValue) ? event.newValue : SHIPPING_PALETTE
      );
    };

    window.addEventListener("storage", handlePaletteStorageChange);

    return () => {
      window.removeEventListener("storage", handlePaletteStorageChange);
    };
  }, []);

  const value = useMemo(
    () => ({
      palette,
      palettes: paletteNames(),
      resolvedTheme,
      setPalette,
      setTheme,
      theme,
      themes: THEME_VALUES,
    }),
    [palette, resolvedTheme, setPalette, theme, setTheme]
  );

  return (
    <ThemeProviderContext.Provider {...props} value={value}>
      {children}
    </ThemeProviderContext.Provider>
  );
}

export const useTheme = () => {
  const context = useContext(ThemeProviderContext);

  if (context === undefined) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }

  return context;
};
