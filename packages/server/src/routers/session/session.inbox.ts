import { type } from "@orpc/server";
import type { InboxMode } from "@workspace/agent";
import type { AgentUserTurn } from "@workspace/agent-client";
import type { ModelRef } from "@workspace/shared/model";
import z from "zod";

import { ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import { sessionHost } from "../../runtime";
import { SQLiteStore } from "../../storage/sqlite-store";
import { inboxItemIdSchema } from "./session.schema";

/**
 * List queued inbox items for a session.
 *
 * Claimed items are deleted from the inbox table, so this returns only items
 * still waiting to run.
 */
export const listInboxItems = publicProcedure
  .route({ method: "GET", path: "/sessions/{sessionId}/inbox" })
  .input(z.object({ sessionId: z.string() }))
  .handler(async ({ input }) => {
    const store = new SQLiteStore();
    return { items: await store.listInboxItems(input.sessionId) };
  });

/**
 * Enqueue an inbox item through the shared Session Host admission rules.
 *
 * Retries with the same `(sessionId, dedupeKey)` return the existing item.
 */
export const enqueueInboxItem = publicProcedure
  .route({ method: "POST", path: "/sessions/{sessionId}/inbox" })
  .errors({
    SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND,
    MODEL_NOT_FOUND: ErrorMap.MODEL_NOT_FOUND,
    PROVIDER_KEY_MISSING: ErrorMap.PROVIDER_KEY_MISSING,
    MODEL_UNSUPPORTED_INPUT: ErrorMap.MODEL_UNSUPPORTED_INPUT,
  })
  .input(
    type<{
      sessionId: string;
      dedupeKey: string;
      mode: InboxMode;
      turn: AgentUserTurn;
      model: ModelRef;
      modelEffort?: string;
      /** Accepted on the wire for client compatibility; existing sessions keep their own binding. */
      projectId?: string;
    }>()
  )
  .handler(
    async ({ input }) =>
      await sessionHost.enqueueInboxItem({
        sessionId: input.sessionId,
        dedupeKey: input.dedupeKey,
        mode: input.mode,
        turn: input.turn,
        model: input.model,
        ...(input.modelEffort === undefined
          ? {}
          : { modelEffort: input.modelEffort }),
      })
  );

/** Remove one inbox item. */
export const cancelInboxItem = publicProcedure
  .route({
    method: "DELETE",
    path: "/sessions/{sessionId}/inbox/{itemId}",
  })
  .input(inboxItemIdSchema)
  .handler(async ({ input }) => {
    const store = new SQLiteStore();
    return {
      removed: await store.deleteInboxItems(input.sessionId, [input.itemId]),
    };
  });

/** Clear all queued inbox items for a session. */
export const clearInboxItems = publicProcedure
  .route({ method: "DELETE", path: "/sessions/{sessionId}/inbox" })
  .input(z.object({ sessionId: z.string() }))
  .handler(async ({ input }) => {
    const store = new SQLiteStore();
    return { removed: await store.deleteInboxItems(input.sessionId) };
  });
