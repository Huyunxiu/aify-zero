/**
 * The address rule shared by the two selections the session panel reads.
 *
 * A subagent and a Side Session are both "the record the panel is showing", and
 * both live in the query string of the session address. The choice is a
 * selection, not a visibility: it stands whether or not the panel is open, and
 * clicking the same one again is not a new step in history. Writing that rule
 * once keeps the two selections from drifting.
 */
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import * as React from "react";

import { validateSessionSearch } from "../lib/session/session-search";
import type { SessionSearch } from "../lib/session/session-search";

/** The two ids the panel selection reads from the address. */
export type SelectionKey = "side" | "subagent";

export type SelectionAddress = {
  /** The record the address names; undefined when it names none. */
  readonly selectedId: string | undefined;
  /** Points the address at one record. */
  readonly select: (id: string) => void;
  /** Takes the choice back. */
  readonly clear: () => void;
};

export function useSelectionAddress(key: SelectionKey): SelectionAddress {
  const search: Record<string, unknown> = useSearch({ strict: false });
  const params: Record<string, unknown> = useParams({ strict: false });
  const navigate = useNavigate();

  const sessionId =
    typeof params.sessionId === "string" ? params.sessionId : undefined;

  // The panel belongs to a session that has an id in its address. The session
  // list screen has no panel, so it names no record.
  const selectedId =
    sessionId === undefined ? undefined : validateSessionSearch(search)[key];

  const writeAddress = React.useCallback(
    (next: SessionSearch) => {
      if (sessionId === undefined) {
        return;
      }

      // Only the first selection adds a step to history. A later one replaces
      // it, so Back returns to this session and does not walk through the
      // records the reader inspected. Clearing a choice never adds a step.
      const replace = next[key] === undefined || selectedId !== undefined;

      void navigate({
        params: { sessionId },
        replace,
        search: next,
        to: "/sessions/$sessionId",
      });
    },
    [key, navigate, selectedId, sessionId]
  );

  const select = React.useCallback(
    (id: string) => {
      writeAddress({
        ...validateSessionSearch(search),
        [key]: id,
      });
    },
    [key, search, writeAddress]
  );

  const clear = React.useCallback(() => {
    writeAddress({ ...validateSessionSearch(search), [key]: undefined });
  }, [key, search, writeAddress]);

  return { clear, select, selectedId };
}

export type SideAddress = {
  /** The Side Session the address names; undefined when it names none. */
  readonly selectedSideSessionId: string | undefined;
  /** Points the address at a Side Session. */
  readonly select: (sideSessionId: string) => void;
  /** Takes the choice back. */
  readonly clear: () => void;
};

/**
 * Reads which Side Session the session panel shows, and changes that choice.
 *
 * It shares the address rule with the subagent selection: the choice stands in
 * the query string, so a notification for a Side Session can point at its host
 * and name the side in one address.
 */
export function useSideAddress(): SideAddress {
  const { clear, select, selectedId } = useSelectionAddress("side");

  return { clear, select, selectedSideSessionId: selectedId };
}

export type SubagentAddress = {
  /** The subagent the address names; undefined when it names none. */
  readonly selectedSubagentSessionId: string | undefined;
  /** Points the address at a subagent. */
  readonly select: (subagentSessionId: string) => void;
  /** Takes the choice back. */
  readonly clear: () => void;
};

/**
 * Reads which subagent the session panel shows, and changes that choice.
 *
 * The choice lives in the address, so the panel opens the named tab from here.
 * The address rule is the same one the Side Session selection uses.
 */
export function useSubagentAddress(): SubagentAddress {
  const { clear, select, selectedId } = useSelectionAddress("subagent");

  return { clear, select, selectedSubagentSessionId: selectedId };
}
