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
   * Whether the screen opens its create dialog on arrival.
   *
   * The address writes `1`, the shortest form the router serializes. A link
   * can also spell it as a word or a boolean; every spelling reads as `1`.
   */
  add?: 1;
};

/**
 * Reads the flag a link can carry.
 *
 * The router parses `add=1` as a number, and a hand-written link can spell it
 * as a word or a boolean. All three mean the same request.
 */
const readAdd = (value: unknown): 1 | undefined => {
  if (value === true || value === 1 || value === "1" || value === "true") {
    return 1;
  }
  return undefined;
};

/**
 * Reduces raw query parameters to {@link ProviderSearch}.
 *
 * Any other value, including an absent key, means the screen opens with no
 * dialog.
 */
export const validateProviderSearch = (
  search: Record<string, unknown>
): ProviderSearch => ({
  add: readAdd(search.add),
});
