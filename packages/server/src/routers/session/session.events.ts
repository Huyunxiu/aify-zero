import { streamToEventIterator } from "@orpc/server";
import { parseSessionCursor } from "@workspace/agent-client";
import z from "zod";

import { ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import { sessionHost } from "../../runtime";

/**
 * Subscribe to the Session Event Stream across consecutive runs.
 *
 * Brand-new sessions without a database row yet may subscribe first; soft-deleted
 * sessions reject with `SESSION_NOT_FOUND` (ADR 0022).
 */
export const streamSessionEvents = publicProcedure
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
