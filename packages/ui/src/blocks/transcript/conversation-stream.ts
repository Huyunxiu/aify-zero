/**
 * The live conversation client that a page shares with the surfaces beside it.
 *
 * One client owns the stream and the background activity of a session. The page
 * that mounts it owns the client near the top of its tree; the body and the
 * session panel read only the slices they need, so no state travels back up
 * from the body with an effect. See ADR 0075.
 */
import { TITLE_PART_KIND, TITLE_PLUGIN_ID } from "@workspace/agent-client";
import type { AgentStreamEvent, AgentToolSet } from "@workspace/agent-client";
import * as React from "react";

import { useSessionClient } from "../../hooks/use-agent-session";
import type { SessionClient } from "../../lib/session/session-client";
import { queryClient } from "../../lib/transport/orpc";
import { orpcSessionTransport } from "../../lib/transport/session-orpc-transport";

export type ConversationClientOptions = {
  /** Whether to start the stream. A disabled client stays idle. */
  readonly enabled?: boolean;
  /** Whether to hydrate turns on mount; a draft stays empty. */
  readonly hydrate: boolean;
  /** Reports a title the extension finished, after the session row invalidation. */
  readonly onSettled?: () => void;
  /** The persisted session; absent while a draft has no row yet. */
  readonly sessionId: string | undefined;
  /** The id the client keys on. */
  readonly sessionKey: string;
};

/**
 * Owns the conversation client of one session body and its sibling surfaces.
 *
 * The title event is handled where the client events arrive. The body keeps
 * using the same client to read its record, and the panel reads the slices it
 * needs, so neither reports its state to the other.
 */
export function useConversationClient({
  enabled = true,
  hydrate,
  onSettled,
  sessionId,
  sessionKey,
}: ConversationClientOptions): SessionClient {
  const onSettledRef = React.useRef(onSettled);
  onSettledRef.current = onSettled;

  const onEvent = React.useCallback(
    (event: AgentStreamEvent<AgentToolSet>) => {
      const isTitleEnd =
        event.type === "session.title.end" ||
        (event.type === "extension.part.end" &&
          event.pluginId === TITLE_PLUGIN_ID &&
          event.kind === TITLE_PART_KIND);
      if (isTitleEnd && sessionId !== undefined) {
        // The generated title replaces the placeholder in every list that names
        // this session, and the header reads the same row.
        void queryClient.invalidateQueries({
          queryKey: ["getSession", sessionId],
        });
        onSettledRef.current?.();
      }
    },
    [sessionId]
  );

  return useSessionClient({
    enabled,
    hydrate,
    id: sessionKey,
    onEvent,
    transport: orpcSessionTransport,
  });
}
