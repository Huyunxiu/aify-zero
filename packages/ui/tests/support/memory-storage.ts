/**
 * An in-memory `localStorage` for the page tests.
 *
 * One double, so no test has to restate the storage key: a test seeds a token
 * through the module under test, which keeps the key in one place.
 */
export interface MemoryStorage {
  /** Every pair the page holds, for a test that must pin the key itself. */
  readonly entries: () => Record<string, string>;
  readonly getItem: (key: string) => string | null;
  readonly removeItem: (key: string) => void;
  readonly setItem: (key: string, value: string) => void;
}

/** Create one storage object, optionally with pairs already in it. */
export const memoryStorage = (
  initial: Record<string, string> = {}
): MemoryStorage => {
  const entries = new Map(Object.entries(initial));

  return {
    entries: () => Object.fromEntries(entries),
    getItem: (key) => entries.get(key) ?? null,
    removeItem: (key) => {
      entries.delete(key);
    },
    setItem: (key, value) => {
      entries.set(key, value);
    },
  };
};

/** Install one storage object as the page's `localStorage`. */
export const installStorage = (storage: MemoryStorage): void => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: storage,
  });
};
