/**
 * Reads which Side Session the session panel shows, and changes that choice.
 *
 * It shares the address rule with the subagent selection: the choice stands in
 * the query string, so a notification for a Side Session can point at its host
 * and name the side in one address. The rule itself lives in
 * {@link useSelectionAddress}.
 */
import { useSelectionAddress } from "./use-selection-address";

export type SideAddress = {
  /** The Side Session the address names; undefined when it names none. */
  readonly selectedSideSessionId: string | undefined;
  /** Points the address at a Side Session. */
  readonly select: (sideSessionId: string) => void;
  /** Takes the choice back. */
  readonly clear: () => void;
};

export function useSideAddress(): SideAddress {
  const { clear, select, selectedId } = useSelectionAddress("side");

  return { clear, select, selectedSideSessionId: selectedId };
}
