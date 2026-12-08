import { streamToEventIterator, type } from "@orpc/server";
import type { SubagentApprovalAnswer } from "@workspace/agent";
import z from "zod";

import { ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";

/** Create session background activity read and control procedures. */
export function createSessionActivityProcedures(runtime: ServerRuntime) {
  const { sessionHost } = runtime;

  /** List all subagents, in-memory jobs, and pending timers owned by one session. */
  const listSessionActivities = publicProcedure
    .route({ method: "GET", path: "/sessions/{sessionId}/activities" })
    .errors({ SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND })
    .input(z.object({ sessionId: z.string() }))
    .handler(
      async ({ input }) =>
        await sessionHost.listBackgroundActivities(input.sessionId)
    );

  /** Silently stop one running child subagent without waking its parent session. */
  const stopSessionSubagent = publicProcedure
    .route({
      method: "POST",
      path: "/sessions/{sessionId}/subagents/{subagentSessionId}/stop",
    })
    .errors({
      SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND,
      NOT_FOUND: ErrorMap.NOT_FOUND,
    })
    .input(z.object({ sessionId: z.string(), subagentSessionId: z.string() }))
    .handler(
      async ({ input }) =>
        await sessionHost.stopSubagent(input.sessionId, input.subagentSessionId)
    );

  /**
   * Answer the held Tool calls of one parked Subagent.
   *
   * The Subagent continues once every call of its held Step is answered. The
   * call names no model and no turns: the child already holds both.
   */
  const respondSessionSubagentApproval = publicProcedure
    .route({
      method: "POST",
      path: "/sessions/{sessionId}/subagents/{subagentSessionId}/approvals",
    })
    .errors({
      SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND,
      NOT_FOUND: ErrorMap.NOT_FOUND,
      SESSION_BUSY: ErrorMap.SESSION_BUSY,
    })
    .input(
      type<{
        sessionId: string;
        subagentSessionId: string;
        approvals: SubagentApprovalAnswer[];
      }>()
    )
    .handler(
      async ({ input }) =>
        await sessionHost.respondSubagentApproval(
          input.sessionId,
          input.subagentSessionId,
          input.approvals
        )
    );

  /** Silently kill one running background job without notifying the owner session. */
  const killSessionJob = publicProcedure
    .route({
      method: "POST",
      path: "/sessions/{sessionId}/jobs/{jobId}/kill",
    })
    .errors({
      SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND,
      NOT_FOUND: ErrorMap.NOT_FOUND,
    })
    .input(z.object({ sessionId: z.string(), jobId: z.string() }))
    .handler(
      async ({ input }) =>
        await sessionHost.killJob(input.sessionId, input.jobId)
    );

  /** Stream chronological output chunks and settlement status for one job. */
  const streamJobOutput = publicProcedure
    .route({
      method: "GET",
      path: "/sessions/{sessionId}/jobs/{jobId}/output",
    })
    .errors({
      SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND,
      NOT_FOUND: ErrorMap.NOT_FOUND,
    })
    .input(
      z.object({
        sessionId: z.string(),
        jobId: z.string(),
        fromByte: z.coerce
          .number()
          .int()
          .min(0)
          .max(Number.MAX_SAFE_INTEGER)
          .optional(),
      })
    )
    .handler(async ({ input }) =>
      streamToEventIterator(
        await sessionHost.streamJobOutput(
          input.sessionId,
          input.jobId,
          input.fromByte
        )
      )
    );

  /** Silently cancel one pending follow-up or schedule timer on a session. */
  const cancelSessionTimer = publicProcedure
    .route({
      method: "DELETE",
      path: "/sessions/{sessionId}/timers/{timerId}",
    })
    .errors({ SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND })
    .input(z.object({ sessionId: z.string(), timerId: z.string() }))
    .handler(
      async ({ input }) =>
        await sessionHost.cancelTimer(input.sessionId, input.timerId)
    );

  return {
    listSessionActivities,
    stopSessionSubagent,
    respondSessionSubagentApproval,
    killSessionJob,
    streamJobOutput,
    cancelSessionTimer,
  };
}
