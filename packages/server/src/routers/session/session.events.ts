import { streamToEventIterator } from "@orpc/server";
import { parseSessionCursor } from "@workspace/agent-client";
import z from "zod";

import { ApiError, ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";

/** Create session event streaming procedure bound to one server runtime. */
export function createSessionEventProcedures(runtime: ServerRuntime) {
  const { store, agentRunner } = runtime;

  /**
   * Stream upcoming session events across consecutive runs on one session.
   *
   * Refuses soft-deleted sessions (ADR 0022) while allowing brand-new sessions
   * without a row yet so the UI can subscribe before the first turn lands.
   */
  const streamSessionEvents = publicProcedure
    .route({ method: "GET", path: "/sessions/{sessionId}/events" })
    .errors({ SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND })
    .input(
      z.object({
        sessionId: z.string(),
        since: z.string().optional(),
      })
    )
    .handler(async ({ input }) => {
      const since = input.since ? parseSessionCursor(input.since) : undefined;

      const row = await store.findSessionRow(input.sessionId);
      if (row !== null && row.deletedAt !== null) {
        throw new ApiError("SESSION_NOT_FOUND", {
          data: { sessionId: input.sessionId },
        });
      }

      return streamToEventIterator(
        agentRunner.subscribe(input.sessionId, since)
      );
    });

  return { streamSessionEvents };
}
