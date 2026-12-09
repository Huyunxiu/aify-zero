import type { InboxPayload } from "@workspace/agent-client";

import type { SessionTimers, TimerStore } from "./types";

/**
 * Bind a timer store to one session.
 *
 * The tools get this view: the session identity and the start payload are fixed
 * here, so a tool cannot know them and cannot set a timer for another session.
 * The payload takes the model **at assembly time**, because after a process
 * restart memory holds no other source (ADR 0016).
 * @param store - The timer store surface.
 * @param input.sessionId - The session this view belongs to.
 * @param input.payload - The host settings the firing run starts with.
 * @returns A timer view that reaches this session only.
 */
export const bindSessionTimers = (
  store: TimerStore,
  { sessionId, payload }: { sessionId: string; payload: InboxPayload }
): SessionTimers => ({
  set: async (input) =>
    await store.insertTimer({
      sessionId,
      toolCallId: input.toolCallId,
      note: input.note,
      dueAt: input.dueAt,
      payload,
    }),

  list: async () => await store.listTimers(sessionId),

  cancel: async (id) => await store.cancelTimer(sessionId, id),
});
