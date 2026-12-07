/**
 * Reads which Side Session the session panel shows, and changes that choice.
 *
 * The choice lives in the address, next to the subagent selection. A
 * notification for a Side Session points at the host and names the side here,
 * so one click opens the host and focuses that tab. Clicking the same side
 * session again is not a new step in history.
 */
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import * as React from "react";

import {
  readSideSessionId,
  validateSessionSearch,
} from "../lib/session-search";
import type { SessionSearch } from "../lib/session-search";

export type SideAddress = {
  /** The Side Session the address names; undefined when it names none. */
  readonly selectedSideSessionId: string | undefined;
  /** Points the address at a Side Session. */
  readonly select: (sideSessionId: string) => void;
  /** Takes the choice back. */
  readonly clear: () => void;
};

export function useSideAddress(): SideAddress {
  const search: Record<string, unknown> = useSearch({ strict: false });
  const params: Record<string, unknown> = useParams({ strict: false });
  const navigate = useNavigate();

  const sessionId =
    typeof params.sessionId === "string" ? params.sessionId : undefined;

  // The panel belongs to a session that has an id in its address. The session
  // list screen has no panel, so it names no Side Session.
  const selectedSideSessionId =
    sessionId === undefined ? undefined : readSideSessionId(search);

  const writeAddress = React.useCallback(
    (next: SessionSearch) => {
      if (sessionId === undefined) {
        return;
      }

      const replace =
        next.side === undefined || selectedSideSessionId !== undefined;

      void navigate({
        params: { sessionId },
        replace,
        search: next,
        to: "/sessions/$sessionId",
      });
    },
    [navigate, selectedSideSessionId, sessionId]
  );

  const select = React.useCallback(
    (sideSessionId: string) => {
      writeAddress({
        ...validateSessionSearch(search),
        side: sideSessionId,
      });
    },
    [search, writeAddress]
  );

  const clear = React.useCallback(() => {
    writeAddress({ ...validateSessionSearch(search), side: undefined });
  }, [search, writeAddress]);

  return { clear, select, selectedSideSessionId };
}
