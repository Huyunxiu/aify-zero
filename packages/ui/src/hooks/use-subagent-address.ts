/**
 * Reads which subagent the session panel shows, and changes that choice.
 *
 * The choice lives in the address, so this hook is the only place that reads and
 * writes it: a click on a `create-subagent` row writes it, and the panel reads it
 * when it mounts. Two readers of one address would drift apart, so both go
 * through here. The rule itself lives in {@link useSelectionAddress}.
 */
import { useSelectionAddress } from "./use-selection-address";

export type SubagentAddress = {
  /** The subagent the address names; undefined when it names none. */
  readonly selectedSubagentSessionId: string | undefined;
  /** Points the address at a subagent. */
  readonly select: (subagentSessionId: string) => void;
  /** Takes the choice back. */
  readonly clear: () => void;
};

export function useSubagentAddress(): SubagentAddress {
  const { clear, select, selectedId } = useSelectionAddress("subagent");

  return { clear, select, selectedSubagentSessionId: selectedId };
}
