import { type } from "@orpc/server";
import type { InboxMode } from "@workspace/agent";
import type { AgentUserTurn } from "@workspace/agent-client";
import type { ModelRef } from "@workspace/shared/model";
import z from "zod";

import { ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";
import { inboxItemIdSchema } from "./session.schema";

/** Create session Inbox procedures bound to one server runtime. */
export function createSessionInboxProcedures(runtime: ServerRuntime) {
  const { store, sessionHost, agentRunner } = runtime;

  /** List queued Inbox Items for one session. */
  const listInboxItems = publicProcedure
    .route({ method: "GET", path: "/sessions/{sessionId}/inbox" })
    .input(z.object({ sessionId: z.string() }))
    .handler(async ({ input }) => ({
      items: await store.listInboxItems(input.sessionId),
    }));

  /**
   * Enqueue one Inbox Item through the shared Session Host admission rules.
   */
  const enqueueInboxItem = publicProcedure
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

  /** Remove one Inbox Item by id. */
  const cancelInboxItem = publicProcedure
    .route({
      method: "DELETE",
      path: "/sessions/{sessionId}/inbox/{itemId}",
    })
    .input(inboxItemIdSchema)
    .handler(async ({ input }) => ({
      // Through the runner: it writes the ledger note that says a person withdrew this.
      removed: await agentRunner.cancelInbox(input.sessionId, [input.itemId]),
    }));

  /** Clear all queued Inbox Items for one session. */
  const clearInboxItems = publicProcedure
    .route({ method: "DELETE", path: "/sessions/{sessionId}/inbox" })
    .input(z.object({ sessionId: z.string() }))
    .handler(async ({ input }) => ({
      removed: await agentRunner.cancelInbox(input.sessionId),
    }));

  return {
    listInboxItems,
    enqueueInboxItem,
    cancelInboxItem,
    clearInboxItems,
  };
}
