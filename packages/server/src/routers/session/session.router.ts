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
import type { ServerRuntime } from "../../runtime";
import { modelRefSchema } from "../settings/settings.schema";
import { createSessionActivityProcedures } from "./session.activities";
import { createSessionEventProcedures } from "./session.events";
import { createSessionInboxProcedures } from "./session.inbox";
import { createSessionQueryProcedures } from "./session.queries";
import {
  approvalPolicySchema,
  createSideSessionSchema,
  forkSessionSchema,
  sideSessionHostSchema,
} from "./session.schema";
import { createSessionTraceProcedures } from "./session.trace";

/** Create session lifecycle and query procedures bound to one server runtime. */
export function createSessionRouter(runtime: ServerRuntime) {
  const { sessionHost } = runtime;

  const {
    listSessionActivities,
    stopSessionSubagent,
    respondSessionSubagentApproval,
    killSessionJob,
    streamJobOutput,
    cancelSessionTimer,
  } = createSessionActivityProcedures(runtime);
  const { streamSessionEvents } = createSessionEventProcedures(runtime);
  const { listInboxItems, enqueueInboxItem, cancelInboxItem, clearInboxItems } =
    createSessionInboxProcedures(runtime);
  const {
    getTraceOverview,
    queryTraceSpans,
    getTraceSpanDetail,
    listRecentTraceSessions,
  } = createSessionTraceProcedures(runtime);
  const {
    markSessionRead,
    listSessions,
    getSession,
    updateSession,
    listSessionTurns,
    listSessionTranscript,
    listTurnSteps,
    listSessionResources,
    getContextBreakdown,
    setApprovalPolicy,
    setAllowRules,
  } = createSessionQueryProcedures(runtime);

  const createSession = publicProcedure
    .route({ method: "POST", path: "/sessions" })
    .errors({
      BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND,
      COMPUTER_NOT_FOUND: ErrorMap.COMPUTER_NOT_FOUND,
      COMPUTER_UNAVAILABLE: ErrorMap.COMPUTER_UNAVAILABLE,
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
        /** Attached Project id; omitted or `null` starts a project-less session. */
        projectId?: string | null;
        /** Explicit target Computer id for a project-less session. */
        computerId?: string;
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
        ...(input.approvals === undefined
          ? {}
          : { approvals: input.approvals }),
        model: input.model,
        ...(input.modelEffort === undefined
          ? {}
          : { modelEffort: input.modelEffort }),
        ...(input.botId === undefined ? {} : { botId: input.botId }),
        ...(input.projectId === undefined
          ? {}
          : { projectId: input.projectId }),
        ...(input.computerId === undefined
          ? {}
          : { computerId: input.computerId }),
        ...(input.inboxId === undefined ? {} : { inboxId: input.inboxId }),
        ...(approvalPolicy === undefined ? {} : { approvalPolicy }),
      });
    });

  /** Resume a paused session queue so queued items continue advancing. */
  const resumeSession = publicProcedure
    .route({ method: "POST", path: "/sessions/{sessionId}/resume" })
    .input(z.object({ sessionId: z.string() }))
    .handler(({ input }) => sessionHost.resumeSession(input.sessionId));

  /** Continue a session stopped by Run Guard (`interrupted`) with a fresh budget. */
  const continueSession = publicProcedure
    .route({ method: "POST", path: "/sessions/{sessionId}/continue" })
    .errors({
      SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND,
      SESSION_NOT_RUNNABLE: ErrorMap.SESSION_NOT_RUNNABLE,
      SESSION_BUSY: ErrorMap.SESSION_BUSY,
      MODEL_NOT_FOUND: ErrorMap.MODEL_NOT_FOUND,
      PROVIDER_KEY_MISSING: ErrorMap.PROVIDER_KEY_MISSING,
    })
    .input(
      z.object({
        sessionId: z.string(),
        model: modelRefSchema.optional(),
        modelEffort: z.string().optional(),
      })
    )
    .handler(({ input }) => sessionHost.continueSession(input));

  /** Stop the running turn of a session, optionally keeping child subagents alive. */
  const stopSession = publicProcedure
    .route({ method: "POST", path: "/sessions/{sessionId}/stop" })
    .input(
      z.object({
        sessionId: z.string(),
        /** Keep the subagents of this session running when true; absent stops them with the parent. */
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

  const forkSession = publicProcedure
    .route({ method: "POST", path: "/sessions/{sessionId}/fork" })
    .errors({
      SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND,
      TURN_NOT_FOUND: ErrorMap.TURN_NOT_FOUND,
      TURN_NOT_FORKABLE: ErrorMap.TURN_NOT_FORKABLE,
      FORK_WOULD_CUT_PENDING_WORK: ErrorMap.FORK_WOULD_CUT_PENDING_WORK,
      NOTHING_TO_FORK: ErrorMap.NOTHING_TO_FORK,
    })
    .input(forkSessionSchema)
    .handler(
      async ({ input }) =>
        await sessionHost.forkSession(input.sessionId, input.turnId)
    );

  /** Manually compact an idle session and return the active stream id. */
  const compactSession = publicProcedure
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

  /** Soft-delete a session and its subagent subtree (ADR 0022) and release subtree Sandboxes. */
  const deleteSession = publicProcedure
    .route({ method: "DELETE", path: "/sessions/{sessionId}" })
    .errors({ SESSION_BUSY: ErrorMap.SESSION_BUSY })
    .input(z.object({ sessionId: z.string() }))
    .handler(async ({ input }) => {
      const { removed } = await sessionHost.deleteSession(input.sessionId);
      return { sessionId: input.sessionId, removed };
    });

  /**
   * Create a Side Session under one host session.
   *
   * The body may carry the first prompt. The row and that item are one request:
   * a prompt the queue refuses removes the row again.
   */
  const createSideSession = publicProcedure
    .route({ method: "POST", path: "/sessions/{sessionId}/side-sessions" })
    .errors({
      MODEL_NOT_FOUND: ErrorMap.MODEL_NOT_FOUND,
      MODEL_UNSUPPORTED_INPUT: ErrorMap.MODEL_UNSUPPORTED_INPUT,
      PROVIDER_KEY_MISSING: ErrorMap.PROVIDER_KEY_MISSING,
      SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND,
      SESSION_NOT_RUNNABLE: ErrorMap.SESSION_NOT_RUNNABLE,
    })
    .input(createSideSessionSchema)
    .handler(async ({ input }) => {
      const hasPrompt =
        input.text !== undefined || (input.files?.length ?? 0) > 0;

      return await sessionHost.createSideSession({
        hostSessionId: input.sessionId,
        ...(hasPrompt && input.model !== undefined
          ? {
              prompt: {
                text: input.text ?? "",
                ...(input.files === undefined ? {} : { files: input.files }),
                model: input.model,
                ...(input.modelEffort === undefined
                  ? {}
                  : { modelEffort: input.modelEffort }),
              },
            }
          : {}),
      });
    });

  /** List the Side Sessions of one host session, newest activity first. */
  const listSideSessions = publicProcedure
    .route({ method: "GET", path: "/sessions/{sessionId}/side-sessions" })
    .input(sideSessionHostSchema)
    .handler(async ({ input }) => ({
      sessions: await runtime.store.listSideSessions(input.sessionId),
    }));

  /** Detach a Side Session from its host and return the promoted row. */
  const promoteSideSession = publicProcedure
    .route({ method: "POST", path: "/sessions/{sessionId}/promote" })
    .errors({
      SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND,
      SESSION_NOT_SIDE: ErrorMap.SESSION_NOT_SIDE,
    })
    .input(sideSessionHostSchema)
    .handler(async ({ input }) => {
      const { sessionId } = await sessionHost.promoteSideSession(
        input.sessionId
      );
      const session = await runtime.store.getSessionById(sessionId);
      return { session, sessionId };
    });

  return {
    createSession,
    setApprovalPolicy,
    setAllowRules,
    deleteSession,
    listSessions,
    getSession,
    updateSession,
    markSessionRead,
    listSessionTurns,
    listSessionTranscript,
    listTurnSteps,
    listSessionResources,
    getContextBreakdown,
    getTraceOverview,
    queryTraceSpans,
    getTraceSpanDetail,
    listRecentTraceSessions,
    compactSession,
    forkSession,
    createSideSession,
    listSideSessions,
    promoteSideSession,
    streamSessionEvents,
    listSessionActivities,
    stopSessionSubagent,
    respondSessionSubagentApproval,
    killSessionJob,
    streamJobOutput,
    cancelSessionTimer,
    resumeSession,
    continueSession,
    stopSession,
    listInboxItems,
    enqueueInboxItem,
    cancelInboxItem,
    clearInboxItems,
  };
}
