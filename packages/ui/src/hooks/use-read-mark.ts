import * as React from "react";

import { AUTOMATION_QUERY_KEYS } from "../blocks/automations/automation-queries";
import {
  createReadMarkSync,
  documentVisibility,
} from "../lib/session/read-mark";
import type { ReadMarkSync } from "../lib/session/read-mark";
import type { SessionClientStatus } from "../lib/session/session-client";
import { client, queryClient } from "../lib/transport/orpc";

export type UseReadMarkOptions = {
  covered: boolean;
  hydrated: boolean;
  runEnded: boolean;
  sessionId: string | undefined;
  status: SessionClientStatus;
  /**
   * What to refresh once the mark lands.
   *
   * A top-level session refreshes the sidebar. A Side Session is not in that
   * list, so its page refreshes the host's side-session query instead.
   */
  refresh?: () => Promise<unknown>;
};

/**
 * Thin React binding over {@link createReadMarkSync}.
 *
 * The sync module holds the ADR-0020 rule; this hook gives it the current
 * session state and takes the visibility listener down on unmount.
 */
export function useReadMark({
  covered,
  hydrated,
  refresh,
  runEnded,
  sessionId,
  status,
}: UseReadMarkOptions): void {
  const [sync] = React.useState<ReadMarkSync>(() =>
    createReadMarkSync({
      markRead: async ({ sessionId: id }) =>
        await client.session.markSessionRead({ sessionId: id }),
      refresh:
        refresh ??
        (async () =>
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["list_sessions"] }),
            // A run that settles changes the Automations badge and its folder.
            // A main session changes neither, and the two reads are cheap.
            queryClient.invalidateQueries({
              queryKey: AUTOMATION_QUERY_KEYS.badge,
            }),
            queryClient.invalidateQueries({
              queryKey: AUTOMATION_QUERY_KEYS.folders,
            }),
          ])),
      visibility: documentVisibility,
    })
  );

  React.useEffect(
    () => () => {
      sync.dispose();
    },
    [sync]
  );

  React.useEffect(() => {
    sync.settle({ covered, hydrated, runEnded, sessionId, status });
  }, [sync, covered, hydrated, runEnded, sessionId, status]);
}
