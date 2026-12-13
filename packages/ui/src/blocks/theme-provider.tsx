import { LOCAL_STORAGE_KEYS } from "@workspace/shared/constants";
import type { Mode, ThemeId } from "@workspace/ui/theme";
import {
  DEFAULT_THEME_ID,
  ICON_STROKE_WIDTH,
  isThemeId,
  lockedThemeMode,
  THEME_ATTR,
  themeIds,
} from "@workspace/ui/theme";
import { LucideProvider } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

export type ModePreference = Mode | "system";
export type ResolvedMode = Mode;

type ThemeProviderProps = {
  children: React.ReactNode;
  defaultMode?: ModePreference;
  defaultThemeId?: ThemeId;
  storageKey?: string;
  disableTransitionOnChange?: boolean;
};

type ThemeProviderState = {
  /** User-selected mode preference (`light`, `dark`, or `system`). */
  mode: ModePreference;
  modes: readonly ModePreference[];
  setMode: (mode: ModePreference) => void;
  /** Resolved light or dark mode applied onto `html`. */
  resolvedMode: ResolvedMode;
  /** Active theme identifier; sets `data-theme` on `html` when non-default. */
  themeId: ThemeId;
  themes: readonly ThemeId[];
  setThemeId: (themeId: ThemeId) => void;
};

const COLOR_SCHEME_QUERY = "(prefers-color-scheme: dark)";
const MODE_VALUES = ["dark", "light", "system"] as const;

const ThemeProviderContext = createContext<ThemeProviderState | undefined>(
  undefined
);

function isModePreference(value: string | null): value is ModePreference {
  if (value === null) {
    return false;
  }

  return MODE_VALUES.includes(value as ModePreference);
}

function getSystemMode(): ResolvedMode {
  if (window.matchMedia(COLOR_SCHEME_QUERY).matches) {
    return "dark";
  }

  return "light";
}

function resolveMode(
  nextThemeId: ThemeId,
  nextMode: ModePreference
): ResolvedMode {
  const locked = lockedThemeMode(nextThemeId);
  if (locked !== null) {
    return locked;
  }

  return nextMode === "system" ? getSystemMode() : nextMode;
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
  defaultMode = "system",
  defaultThemeId = DEFAULT_THEME_ID,
  storageKey = LOCAL_STORAGE_KEYS.THEME,
  disableTransitionOnChange = true,
  ...props
}: ThemeProviderProps) {
  const [mode, setModeState] = useState<ModePreference>(() => {
    const storedMode = localStorage.getItem(storageKey);
    if (isModePreference(storedMode)) {
      return storedMode;
    }

    return defaultMode;
  });

  const [themeId, setThemeIdState] = useState<ThemeId>(() => {
    const storedThemeId = localStorage.getItem(LOCAL_STORAGE_KEYS.UI_THEME);

    return isThemeId(storedThemeId) ? storedThemeId : defaultThemeId;
  });

  const [resolvedMode, setResolvedMode] = useState<ResolvedMode>(() =>
    resolveMode(themeId, mode)
  );

  const lastAppliedRef = useRef<string | null>(null);

  const applyDocumentTheme = useCallback(
    (
      nextThemeId: ThemeId,
      nextMode: ModePreference,
      suppressTransitions: boolean
    ) => {
      const nextResolved = resolveMode(nextThemeId, nextMode);
      const signature = `${nextThemeId}:${nextResolved}`;
      if (lastAppliedRef.current === signature) {
        return;
      }
      lastAppliedRef.current = signature;

      const restoreTransitions =
        suppressTransitions && disableTransitionOnChange
          ? disableTransitionsTemporarily()
          : null;
      const root = document.documentElement;

      root.classList.remove("light", "dark");
      root.classList.add(nextResolved);

      if (nextThemeId === DEFAULT_THEME_ID) {
        root.removeAttribute(THEME_ATTR);
      } else {
        root.setAttribute(THEME_ATTR, nextThemeId);
      }

      setResolvedMode(nextResolved);

      if (restoreTransitions) {
        restoreTransitions();
      }
    },
    [disableTransitionOnChange]
  );

  const setThemeId = useCallback(
    (nextThemeId: ThemeId) => {
      // Apply before painting and before the state update so mode/theme switch atomically.
      applyDocumentTheme(nextThemeId, mode, true);
      localStorage.setItem(LOCAL_STORAGE_KEYS.UI_THEME, nextThemeId);
      setThemeIdState(nextThemeId);
    },
    [applyDocumentTheme, mode]
  );

  const setMode = useCallback(
    (nextMode: ModePreference) => {
      localStorage.setItem(storageKey, nextMode);
      if (lockedThemeMode(themeId) === null) {
        applyDocumentTheme(themeId, nextMode, true);
      }
      setModeState(nextMode);
    },
    [applyDocumentTheme, storageKey, themeId]
  );

  useEffect(() => {
    applyDocumentTheme(themeId, mode, false);

    if (lockedThemeMode(themeId) !== null || mode !== "system") {
      return;
    }

    const mediaQuery = window.matchMedia(COLOR_SCHEME_QUERY);
    const handleChange = () => {
      // Force re-application when OS color scheme flips while mode is "system".
      lastAppliedRef.current = null;
      applyDocumentTheme(themeId, "system", true);
    };

    mediaQuery.addEventListener("change", handleChange);

    // oxlint-disable-next-line typescript/consistent-return
    return () => {
      mediaQuery.removeEventListener("change", handleChange);
    };
  }, [applyDocumentTheme, mode, themeId]);

  useEffect(() => {
    const handleStorageChange = (event: StorageEvent) => {
      if (event.storageArea !== localStorage) {
        return;
      }

      if (event.key === storageKey) {
        setModeState(
          isModePreference(event.newValue) ? event.newValue : defaultMode
        );
        return;
      }

      if (event.key === LOCAL_STORAGE_KEYS.UI_THEME) {
        setThemeIdState(
          isThemeId(event.newValue) ? event.newValue : defaultThemeId
        );
      }
    };

    window.addEventListener("storage", handleStorageChange);

    return () => {
      window.removeEventListener("storage", handleStorageChange);
    };
  }, [defaultMode, defaultThemeId, storageKey]);

  const themes = useMemo(() => themeIds(), []);

  const value = useMemo(
    () => ({
      mode,
      modes: MODE_VALUES,
      resolvedMode,
      setMode,
      setThemeId,
      themeId,
      themes,
    }),
    [mode, resolvedMode, setMode, setThemeId, themeId, themes]
  );

  return (
    <ThemeProviderContext.Provider {...props} value={value}>
      <LucideProvider strokeWidth={ICON_STROKE_WIDTH}>
        {children}
      </LucideProvider>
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
