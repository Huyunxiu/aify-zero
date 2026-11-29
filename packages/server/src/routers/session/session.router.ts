import { type } from "@orpc/server";
import type { AgentToolSet } from "@workspace/agent";
import type {
  AgentTurn,
  TextStreamToolApprovalResponseEvent,
} from "@workspace/agent-client";
import type { ModelRef } from "@workspace/shared/model";
import z from "zod";

import { ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import { sessionHost } from "../../runtime";
import { modelRefSchema } from "../settings/settings.schema";
import { streamSessionEvents } from "./session.events";
import {
  cancelInboxItem,
  clearInboxItems,
  enqueueInboxItem,
  listInboxItems,
} from "./session.inbox";
import {
  getSession,
  listSessionResources,
  listSessions,
  listSessionTurns,
  markSessionRead,
  setApprovalPolicy,
  updateSession,
} from "./session.queries";
import { approvalPolicySchema, forkSessionSchema } from "./session.schema";

const createSession = publicProcedure
  .route({ method: "POST", path: "/sessions" })
  .errors({
    BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND,
    MODEL_NOT_FOUND: ErrorMap.MODEL_NOT_FOUND,
    PROVIDER_KEY_MISSING: ErrorMap.PROVIDER_KEY_MISSING,
    MODEL_UNSUPPORTED_INPUT: ErrorMap.MODEL_UNSUPPORTED_INPUT,
    PROJECT_NOT_FOUND: ErrorMap.PROJECT_NOT_FOUND,
    SESSION_BUSY: ErrorMap.SESSION_BUSY,
    SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND,
  })
  .input(
    type<{
      sessionId: string;
      turns: AgentTurn<AgentToolSet>[];
      approvals?: TextStreamToolApprovalResponseEvent[];
      model: ModelRef;
      modelEffort?: string;
      botId?: string;
      /** `null` explicitly detaches any project; `undefined` inherits the Bot default. */
      projectId?: string | null;
      inboxId?: string;
      /** The Approval Policy for the first write. The layer ignores it when the row exists; use setApprovalPolicy then. */
      approvalPolicy?: string;
    }>()
  )
  .handler(async ({ input }) => {
    // The input is a type, not a schema, so parse Approval Policy at the transport edge.
    const approvalPolicy =
      input.approvalPolicy === undefined
        ? undefined
        : approvalPolicySchema.parse(input.approvalPolicy);

    return await sessionHost.createSession({
      sessionId: input.sessionId,
      turns: input.turns,
      ...(input.approvals === undefined ? {} : { approvals: input.approvals }),
      model: input.model,
      ...(input.modelEffort === undefined
        ? {}
        : { modelEffort: input.modelEffort }),
      ...(input.botId === undefined ? {} : { botId: input.botId }),
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      ...(input.inboxId === undefined ? {} : { inboxId: input.inboxId }),
      ...(approvalPolicy === undefined ? {} : { approvalPolicy }),
    });
  });

/**
 * Resume a paused session queue.
 *
 * After a failure or user stop, the runner pauses automatic queue advancement
 * so a bad item does not repeat the same error. Clearing the pause state wakes
 * the queue to check the inbox again.
 */
export const resumeSession = publicProcedure
  .route({ method: "POST", path: "/sessions/{sessionId}/resume" })
  .input(z.object({ sessionId: z.string() }))
  .handler(({ input }) => sessionHost.resumeSession(input.sessionId));

/**
 * Stop the running turn of a session.
 *
 * A turn outlives its originating request (ADR 0027), so this is the single
 * stop entry point. `keepSubagents` controls whether running subagents continue
 * and report later or stop with the parent run.
 */
export const stopSession = publicProcedure
  .route({ method: "POST", path: "/sessions/{sessionId}/stop" })
  .input(
    z.object({
      sessionId: z.string(),
      /**
       * Keep the subagents of this session running. Absent means the default:
       * the stop takes them with it.
       */
      keepSubagents: z.boolean().optional(),
    })
  )
  .handler(({ input }) =>
    sessionHost.stopSession(
      input.sessionId,
      input.keepSubagents === undefined
        ? undefined
        : { keepSubagents: input.keepSubagents }
    )
  );

export const forkSession = publicProcedure
  .route({ method: "POST", path: "/sessions/{sessionId}/fork" })
  .errors({
    SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND,
    MESSAGE_NOT_FOUND: ErrorMap.MESSAGE_NOT_FOUND,
    NOTHING_TO_FORK: ErrorMap.NOTHING_TO_FORK,
  })
  .input(forkSessionSchema)
  .handler(
    async ({ input }) =>
      await sessionHost.forkSession(input.sessionId, input.messageId)
  );

/** Compact an idle session manually and return the created stream id. */
export const compactSession = publicProcedure
  .route({ method: "POST", path: "/sessions/{sessionId}/compact" })
  .errors({
    MODEL_NOT_FOUND: ErrorMap.MODEL_NOT_FOUND,
    PROVIDER_KEY_MISSING: ErrorMap.PROVIDER_KEY_MISSING,
    SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND,
    SESSION_BUSY: ErrorMap.SESSION_BUSY,
    NOTHING_TO_COMPACT: ErrorMap.NOTHING_TO_COMPACT,
  })
  .input(z.object({ sessionId: z.string(), model: modelRefSchema }))
  .handler(
    async ({ input }) =>
      await sessionHost.compactSession(input.sessionId, input.model)
  );

/**
 * Soft-delete a session and its subagent subtree (ADR 0022).
 *
 * Idempotent when absent or already deleted (`removed: false`); rejects with
 * `SESSION_BUSY` while a run is live.
 */
export const deleteSession = publicProcedure
  .route({ method: "DELETE", path: "/sessions/{sessionId}" })
  .errors({ SESSION_BUSY: ErrorMap.SESSION_BUSY })
  .input(z.object({ sessionId: z.string() }))
  .handler(async ({ input }) => {
    const { removed } = await sessionHost.deleteSession(input.sessionId);
    return { sessionId: input.sessionId, removed };
  });

export const session = {
  createSession,
  setApprovalPolicy,
  deleteSession,
  listSessions,
  getSession,
  updateSession,
  markSessionRead,
  listSessionTurns,
  listSessionResources,
  compactSession,
  forkSession,
  streamSessionEvents,
  resumeSession,
  stopSession,
  listInboxItems,
  enqueueInboxItem,
  cancelInboxItem,
  clearInboxItems,
};
