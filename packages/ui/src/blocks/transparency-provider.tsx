import { LOCAL_STORAGE_KEYS } from "@workspace/shared/constants";
import {
  loadBackgroundImage,
  saveBackgroundImage,
} from "@workspace/ui/theme/background-image";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import type { ReactNode } from "react";

const {
  TRANSPARENCY,
  TRANSPARENCY_LEVEL,
  BACKGROUND_BLUR,
  BACKGROUND_IMAGE_REVISION,
} = LOCAL_STORAGE_KEYS;

function readSlider(key: string, max: number, fallback: number) {
  const stored = localStorage.getItem(key);
  const value = Number(stored);
  return stored?.trim() && Number.isInteger(value) && value >= 0 && value <= max
    ? value
    : fallback;
}

function useStoredSlider(key: string, max: number, fallback: number) {
  const [value, setValue] = useState(() => readSlider(key, max, fallback));

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (
        event.storageArea === localStorage &&
        (event.key === key || event.key === null)
      ) {
        setValue(readSlider(key, max, fallback));
      }
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key, max, fallback]);

  return {
    value,
    max,
    onChange(next: number) {
      localStorage.setItem(key, String(next));
      setValue(next);
    },
  };
}

function useBackgroundImage(enabled: boolean) {
  const [image, setImage] = useState<Blob | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === BACKGROUND_IMAGE_REVISION) {
        setRevision((value) => value + 1);
      }
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  useEffect(() => {
    if (!enabled) {
      setImage(null);
      return;
    }
    let current = true;
    setBusy(true);
    setError(false);
    void loadBackgroundImage().then(
      (stored) => {
        if (current) {
          setImage(stored);
          setBusy(false);
        }
      },
      () => {
        if (current) {
          setError(true);
          setBusy(false);
        }
      }
    );
    return () => {
      current = false;
    };
  }, [enabled, revision]);

  useLayoutEffect(() => {
    if (!image || !enabled) {
      return;
    }
    const url = URL.createObjectURL(image);
    const { style } = document.documentElement;
    style.setProperty("--background-image-local", `url("${url}")`);
    return () => {
      style.removeProperty("--background-image-local");
      URL.revokeObjectURL(url);
    };
  }, [enabled, image]);

  const change = async (file: File | null) => {
    setBusy(true);
    setError(false);
    try {
      await saveBackgroundImage(file);
      setRevision((value) => value + 1);
      localStorage.setItem(BACKGROUND_IMAGE_REVISION, crypto.randomUUID());
    } catch {
      setError(true);
      setBusy(false);
    }
  };

  return {
    busy,
    change,
    error,
    hasImage: Boolean(image),
    reject: () => setError(true),
  };
}

function useTransparencySettings() {
  const [enabled, setEnabledState] = useState(
    () => localStorage.getItem(TRANSPARENCY) === "true"
  );
  const background = useBackgroundImage(enabled);
  const level = useStoredSlider(TRANSPARENCY_LEVEL, 100, 60);
  const blur = useStoredSlider(BACKGROUND_BLUR, 32, 0);

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.storageArea !== localStorage) {
        return;
      }
      if (event.key === TRANSPARENCY || event.key === null) {
        setEnabledState(localStorage.getItem(TRANSPARENCY) === "true");
      }
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.toggleAttribute("data-transparency", enabled);
    root.toggleAttribute(
      "data-native-glass",
      enabled && window.aifyDesktop?.platform === "darwin"
    );

    return () => {
      root.toggleAttribute("data-transparency", false);
      root.toggleAttribute("data-native-glass", false);
    };
  }, [enabled]);

  useLayoutEffect(() => {
    const { style } = document.documentElement;
    style.setProperty("--transparency-level", String(level.value / 100));
    return () => {
      style.removeProperty("--transparency-level");
    };
  }, [level.value]);

  useLayoutEffect(() => {
    if (!enabled || !background.hasImage) {
      return;
    }
    const { style } = document.documentElement;
    style.setProperty("--background-blur", `${blur.value}px`);
    return () => {
      style.removeProperty("--background-blur");
    };
  }, [enabled, background.hasImage, blur.value]);

  const setEnabled = useCallback((value: boolean) => {
    localStorage.setItem(TRANSPARENCY, String(value));
    setEnabledState(value);
  }, []);

  return {
    enabled,
    background,
    level,
    blur,
    setEnabled,
  };
}

const TransparencyContext = createContext<ReturnType<
  typeof useTransparencySettings
> | null>(null);

export function TransparencyProvider({ children }: { children: ReactNode }) {
  const settings = useTransparencySettings();
  return (
    <TransparencyContext.Provider value={settings}>
      {children}
    </TransparencyContext.Provider>
  );
}

export function useTransparency() {
  const context = useContext(TransparencyContext);
  if (!context) {
    throw new Error("TransparencyProvider is missing");
  }
  return context;
}
