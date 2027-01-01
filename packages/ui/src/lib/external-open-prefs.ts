import { LOCAL_STORAGE_KEYS } from "@workspace/shared/constants";

const prefListeners = new Set<() => void>();

function readPrefMap(): Record<string, string> {
  if (globalThis.localStorage === undefined) {
    return {};
  }
  try {
    const raw = globalThis.localStorage.getItem(
      LOCAL_STORAGE_KEYS.EXTERNAL_OPEN_APP_PREFS
    );
    if (!raw) {
      return {};
    }
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return {};
    }
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string" && value.trim() !== "") {
        out[key] = value;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Read the remembered external app ID for an extension or directory key. */
export function readPreferredExternalApp(preferenceKey: string): string | null {
  return readPrefMap()[preferenceKey] ?? null;
}

/** Persist the operator's preferred external app ID for an extension or directory key. */
export function writePreferredExternalApp(
  preferenceKey: string,
  appId: string
): void {
  if (globalThis.localStorage === undefined) {
    return;
  }
  try {
    const next = {
      ...readPrefMap(),
      [preferenceKey]: appId,
    };
    globalThis.localStorage.setItem(
      LOCAL_STORAGE_KEYS.EXTERNAL_OPEN_APP_PREFS,
      JSON.stringify(next)
    );
    for (const listener of prefListeners) {
      listener();
    }
  } catch {
    // Browser storage may throw in private mode or when quota is exceeded.
  }
}

/** Subscribe to external app preference updates within the current window. */
export function subscribePreferredExternalApps(
  listener: () => void
): () => void {
  prefListeners.add(listener);
  return () => {
    prefListeners.delete(listener);
  };
}
