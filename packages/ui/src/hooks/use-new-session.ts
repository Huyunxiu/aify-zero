import { useNavigate } from "@tanstack/react-router";
import { DEFAULT_BOT_ID, generateSessionId } from "@workspace/agent-client";
import { useCallback } from "react";

/**
 * Start a new session.
 *
 * This hook returns the action only. A caller that wants the keyboard shortcut
 * also calls `useNewSessionShortcut`, so the listener is registered once.
 */
export function useNewSession(): () => void {
  const navigate = useNavigate();

  return useCallback(() => {
    void navigate({
      to: "/sessions/$sessionId",
      params: { sessionId: generateSessionId() },
      search: { botId: DEFAULT_BOT_ID },
    });
  }, [navigate]);
}
