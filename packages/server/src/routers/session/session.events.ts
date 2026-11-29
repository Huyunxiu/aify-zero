import { streamToEventIterator } from "@orpc/server";
import { parseSessionCursor } from "@workspace/agent-client";
import z from "zod";

import { ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";

/** Create session event streaming procedure bound to one server runtime. */
export function createSessionEventProcedures(runtime: ServerRuntime) {
  const { sessionHost } = runtime;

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
      return streamToEventIterator(
        await sessionHost.subscribeEvents(input.sessionId, since)
      );
    });

  return { streamSessionEvents };
}
