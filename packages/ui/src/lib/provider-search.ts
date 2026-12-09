/**
 * What a provider settings address can say.
 *
 * One key is here: `add` asks the screen to open the new-provider dialog when
 * it mounts. It is a request for one open, not a state the screen keeps. The
 * screen drops the key when the dialog closes, so a reload does not open it
 * again.
 */
export type ProviderSearch = {
  /**
   * The value the address writes: `1`, the shortest form that parses as a
   * flag. The router keeps this value, so the address keeps its spelling.
   */
  add?: 1;
};

/**
 * Reads the flag.
 *
 * The router parses `add=1` as a number; a raw string reaches this function
 * when a caller reads the address without the router. Every other value,
 * including an absent key, does not ask for the dialog.
 */
const readAdd = (value: unknown): 1 | undefined => {
  if (value === 1 || value === "1") {
    return 1;
  }
  return undefined;
};

/**
 * Reduces raw query parameters to {@link ProviderSearch}.
 *
 * Any value other than `1` means the screen opens with no dialog.
 */
export const validateProviderSearch = (
  search: Record<string, unknown>
): ProviderSearch => ({
  add: readAdd(search.add),
});

/** Whether the address asks the screen to open its create dialog. */
export const isAddRequested = (search: ProviderSearch): boolean =>
  search.add === 1;
