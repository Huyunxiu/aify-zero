import { type } from "@orpc/server";
import type { InboxMode } from "@workspace/agent";
import type { AgentUserTurn } from "@workspace/agent-client";
import type { ModelRef } from "@workspace/shared/model";
import z from "zod";

import { ApiError, ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";
import { acceptedEffort, requestedEffort } from "../../session/model-rules";
import { inboxItemIdSchema } from "./session.schema";

/** Create session Inbox procedures bound to one server runtime. */
export function createSessionInboxProcedures(runtime: ServerRuntime) {
  const { store, agentRunner, settingsService } = runtime;

  /** List queued Inbox Items for one session. */
  const listInboxItems = publicProcedure
    .route({ method: "GET", path: "/sessions/{sessionId}/inbox" })
    .input(z.object({ sessionId: z.string() }))
    .handler(async ({ input }) => ({
      items: await store.listInboxItems(input.sessionId),
    }));

  /**
   * Enqueue one Inbox Item with idempotent `(sessionId, dedupeKey)` semantics.
   */
  const enqueueInboxItem = publicProcedure
    .route({ method: "POST", path: "/sessions/{sessionId}/inbox" })
    .errors({
      SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND,
      MODEL_NOT_FOUND: ErrorMap.MODEL_NOT_FOUND,
      PROVIDER_KEY_MISSING: ErrorMap.PROVIDER_KEY_MISSING,
    })
    .input(
      type<{
        sessionId: string;
        dedupeKey: string;
        mode: InboxMode;
        turn: AgentUserTurn;
        model: ModelRef;
        modelEffort?: string;
        projectId?: string;
      }>()
    )
    .handler(async ({ input }) => {
      const session = await store.getSessionById(input.sessionId);
      if (!session) {
        throw new ApiError("SESSION_NOT_FOUND", {
          data: { sessionId: input.sessionId },
        });
      }

      const configured = await settingsService.findConfiguredModel(input.model);
      if (!configured) {
        throw new ApiError("MODEL_NOT_FOUND", { data: input.model });
      }

      const effort = acceptedEffort(
        configured,
        requestedEffort(input.modelEffort)
      );
      const projectId = session.projectId ?? input.projectId ?? undefined;

      // Enqueueing is delivery; AgentRunner starts the run when the session is idle.
      const item = await agentRunner.enqueue({
        sessionId: input.sessionId,
        dedupeKey: input.dedupeKey,
        turn: input.turn,
        model: input.model,
        ...(effort === undefined ? {} : { effort }),
        mode: input.mode,
        ...(projectId === undefined ? {} : { projectId }),
      });

      return { item };
    });

  /** Remove one Inbox Item by id. */
  const cancelInboxItem = publicProcedure
    .route({
      method: "DELETE",
      path: "/sessions/{sessionId}/inbox/{itemId}",
    })
    .input(inboxItemIdSchema)
    .handler(async ({ input }) => ({
      removed: await store.deleteInboxItems(input.sessionId, [input.itemId]),
    }));

  /** Clear all queued Inbox Items for one session. */
  const clearInboxItems = publicProcedure
    .route({ method: "DELETE", path: "/sessions/{sessionId}/inbox" })
    .input(z.object({ sessionId: z.string() }))
    .handler(async ({ input }) => ({
      removed: await store.deleteInboxItems(input.sessionId),
    }));

  return {
    listInboxItems,
    enqueueInboxItem,
    cancelInboxItem,
    clearInboxItems,
  };
}
