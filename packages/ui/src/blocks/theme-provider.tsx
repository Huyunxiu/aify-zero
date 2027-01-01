import { LOCAL_STORAGE_KEYS } from "@workspace/shared/constants";
import type { IconStyle, Mode, ThemeId } from "@workspace/ui/theme";
import {
  DEFAULT_ICON_STYLE,
  DEFAULT_THEME_ID,
  isIconStyle,
  isThemeId,
  lockedThemeMode,
  THEME_ATTR,
  themeIds,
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

import { TransparencyProvider } from "./transparency-provider";

export type ModePreference = Mode | "system";
export type ResolvedMode = Mode;

type ThemeProviderProps = {
  children: React.ReactNode;
  defaultModePreference?: ModePreference;
  defaultThemeId?: ThemeId;
  storageKey?: string;
  disableTransitionOnChange?: boolean;
};

type ThemeProviderState = {
  /** User-selected mode preference (`light`, `dark`, or `system`). */
  modePreference: ModePreference;
  modePreferences: readonly ModePreference[];
  setModePreference: (modePreference: ModePreference) => void;
  /** Resolved light or dark mode applied onto `html`. */
  resolvedMode: ResolvedMode;
  /** Active theme identifier; sets `data-theme` on `html` when non-default. */
  themeId: ThemeId;
  themes: readonly ThemeId[];
  setThemeId: (themeId: ThemeId) => void;
  /** Active Icon Style for the interface icons. */
  iconStyle: IconStyle;
  setIconStyle: (iconStyle: IconStyle) => void;
};

const COLOR_SCHEME_QUERY = "(prefers-color-scheme: dark)";
const MODE_PREFERENCES = ["dark", "light", "system"] as const;

const ThemeProviderContext = createContext<ThemeProviderState | undefined>(
  undefined
);

function isModePreference(value: string | null): value is ModePreference {
  if (value === null) {
    return false;
  }

  return MODE_PREFERENCES.includes(value as ModePreference);
}

function getSystemMode(): ResolvedMode {
  if (window.matchMedia(COLOR_SCHEME_QUERY).matches) {
    return "dark";
  }

  return "light";
}

function resolveMode(
  nextThemeId: ThemeId,
  nextModePreference: ModePreference
): ResolvedMode {
  const locked = lockedThemeMode(nextThemeId);
  if (locked !== null) {
    return locked;
  }

  return nextModePreference === "system" ? getSystemMode() : nextModePreference;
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
  defaultModePreference = "system",
  defaultThemeId = DEFAULT_THEME_ID,
  storageKey = LOCAL_STORAGE_KEYS.THEME,
  disableTransitionOnChange = true,
  ...props
}: ThemeProviderProps) {
  const [modePreference, setModePreferenceState] = useState<ModePreference>(
    () => {
      const storedMode = localStorage.getItem(storageKey);
      if (isModePreference(storedMode)) {
        return storedMode;
      }

      return defaultModePreference;
    }
  );

  const [themeId, setThemeIdState] = useState<ThemeId>(() => {
    const storedThemeId = localStorage.getItem(LOCAL_STORAGE_KEYS.UI_THEME);

    return isThemeId(storedThemeId) ? storedThemeId : defaultThemeId;
  });

  const [iconStyle, setIconStyleState] = useState<IconStyle>(() => {
    const storedIconStyle = localStorage.getItem(LOCAL_STORAGE_KEYS.ICON_STYLE);

    return isIconStyle(storedIconStyle) ? storedIconStyle : DEFAULT_ICON_STYLE;
  });

  const [resolvedMode, setResolvedMode] = useState<ResolvedMode>(() =>
    resolveMode(themeId, modePreference)
  );

  const lastAppliedRef = useRef<string | null>(null);

  const applyDocumentTheme = useCallback(
    (
      nextThemeId: ThemeId,
      nextModePreference: ModePreference,
      suppressTransitions: boolean
    ) => {
      const nextResolved = resolveMode(nextThemeId, nextModePreference);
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
      // Apply before painting and before the state update so the mode preference
      // and the theme switch atomically.
      applyDocumentTheme(nextThemeId, modePreference, true);
      localStorage.setItem(LOCAL_STORAGE_KEYS.UI_THEME, nextThemeId);
      setThemeIdState(nextThemeId);
    },
    [applyDocumentTheme, modePreference]
  );

  const setModePreference = useCallback(
    (nextModePreference: ModePreference) => {
      localStorage.setItem(storageKey, nextModePreference);
      if (lockedThemeMode(themeId) === null) {
        applyDocumentTheme(themeId, nextModePreference, true);
      }
      setModePreferenceState(nextModePreference);
    },
    [applyDocumentTheme, storageKey, themeId]
  );

  const setIconStyle = useCallback((nextIconStyle: IconStyle) => {
    localStorage.setItem(LOCAL_STORAGE_KEYS.ICON_STYLE, nextIconStyle);
    setIconStyleState(nextIconStyle);
  }, []);

  useEffect(() => {
    applyDocumentTheme(themeId, modePreference, false);

    if (lockedThemeMode(themeId) !== null || modePreference !== "system") {
      return;
    }

    const mediaQuery = window.matchMedia(COLOR_SCHEME_QUERY);
    const handleChange = () => {
      // Force re-application when the OS color scheme flips while the mode
      // preference is "system".
      lastAppliedRef.current = null;
      applyDocumentTheme(themeId, "system", true);
    };

    mediaQuery.addEventListener("change", handleChange);

    // oxlint-disable-next-line typescript/consistent-return
    return () => {
      mediaQuery.removeEventListener("change", handleChange);
    };
  }, [applyDocumentTheme, modePreference, themeId]);

  useEffect(() => {
    const handleStorageChange = (event: StorageEvent) => {
      if (event.storageArea !== localStorage) {
        return;
      }

      if (event.key === storageKey) {
        setModePreferenceState(
          isModePreference(event.newValue)
            ? event.newValue
            : defaultModePreference
        );
        return;
      }

      if (event.key === LOCAL_STORAGE_KEYS.UI_THEME) {
        setThemeIdState(
          isThemeId(event.newValue) ? event.newValue : defaultThemeId
        );
        return;
      }

      if (event.key === LOCAL_STORAGE_KEYS.ICON_STYLE) {
        setIconStyleState(
          isIconStyle(event.newValue) ? event.newValue : DEFAULT_ICON_STYLE
        );
      }
    };

    window.addEventListener("storage", handleStorageChange);

    return () => {
      window.removeEventListener("storage", handleStorageChange);
    };
  }, [defaultModePreference, defaultThemeId, storageKey]);

  const themes = useMemo(() => themeIds(), []);

  const value = useMemo(
    () => ({
      iconStyle,
      modePreference,
      modePreferences: MODE_PREFERENCES,
      resolvedMode,
      setIconStyle,
      setModePreference,
      setThemeId,
      themeId,
      themes,
    }),
    [
      iconStyle,
      modePreference,
      resolvedMode,
      setIconStyle,
      setModePreference,
      setThemeId,
      themeId,
      themes,
    ]
  );

  return (
    <ThemeProviderContext.Provider {...props} value={value}>
      <TransparencyProvider>{children}</TransparencyProvider>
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
