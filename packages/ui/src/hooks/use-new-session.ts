import { useNavigate } from "@tanstack/react-router";
import { DEFAULT_BOT_ID, generateSessionId } from "@workspace/agent-client";
import { useCallback, useEffect } from "react";

import { matchesShortcut, NEW_SESSION_SHORTCUT } from "../lib/shortcut";

/**
 * Start a new session, from a click or from the keyboard.
 *
 * The returned function is the one action. The hook also listens on the window
 * for `NEW_SESSION_SHORTCUT`, so the badge and the listener use one definition.
 */
export function useNewSession(): () => void {
  const navigate = useNavigate();

  const createSession = useCallback(() => {
    void navigate({
      to: "/sessions/$sessionId",
      params: { sessionId: generateSessionId() },
      search: { botId: DEFAULT_BOT_ID },
    });
  }, [navigate]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        !matchesShortcut(event, NEW_SESSION_SHORTCUT)
      ) {
        return;
      }

      event.preventDefault();
      createSession();
    };

    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [createSession]);

  return createSession;
}
