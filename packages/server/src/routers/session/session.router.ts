import { type } from "@orpc/server";
import { AgentRunnerError, NothingToCompactError } from "@workspace/agent";
import type { AgentToolSet } from "@workspace/agent";
import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import type {
  AgentTurn,
  AgentUserTurn,
  TextStreamToolApprovalResponseEvent,
} from "@workspace/agent-client";
import { logger } from "@workspace/shared/logger";
import type { ModelRef } from "@workspace/shared/model";
import z from "zod";

import { ApiError, ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";
import {
  acceptedEffort,
  requestedEffort,
  unsupportedInput,
} from "../../session/model-rules";
import { modelRefSchema } from "../settings/settings.schema";
import { createSessionEventProcedures } from "./session.events";
import { createSessionInboxProcedures } from "./session.inbox";
import { createSessionQueryProcedures } from "./session.queries";
import { approvalPolicySchema, forkSessionSchema } from "./session.schema";

/** Translate runner lifecycle errors into transport errors; rethrow anything else. */
function toApiError(error: unknown): never {
  if (error instanceof AgentRunnerError) {
    switch (error.code) {
      case "SESSION_NOT_FOUND": {
        throw new ApiError("SESSION_NOT_FOUND", {
          data: { sessionId: error.data?.sessionId ?? "" },
        });
      }
      case "SESSION_BUSY": {
        throw new ApiError("SESSION_BUSY", {
          data: {
            sessionId: error.data?.sessionId ?? "",
            reason: error.data?.reason as
              | "running"
              | "wait_review"
              | "compacting"
              | undefined,
          },
        });
      }
      case "SESSION_NOT_RUNNABLE": {
        throw new ApiError("SESSION_NOT_RUNNABLE", {
          data: {
            sessionId: error.data?.sessionId ?? "",
            kind: error.data?.kind === "subagent" ? "subagent" : "main",
          },
        });
      }
      case "MESSAGE_NOT_FOUND": {
        throw new ApiError("MESSAGE_NOT_FOUND", {
          data: {
            sessionId: error.data?.sessionId ?? "",
            ...(error.data?.messageId
              ? { messageId: error.data.messageId }
              : {}),
          },
        });
      }
      case "NOTHING_TO_FORK": {
        throw new ApiError("NOTHING_TO_FORK");
      }
      default: {
        throw error;
      }
    }
  }

  if (error instanceof NothingToCompactError) {
    throw new ApiError("NOTHING_TO_COMPACT");
  }

  throw error;
}

/** Create session lifecycle and query procedures bound to one server runtime. */
export function createSessionRouter(runtime: ServerRuntime) {
  const {
    store,
    agentRunner,
    sandboxes,
    botService,
    projectRepo,
    settingsService,
  } = runtime;

  const { streamSessionEvents } = createSessionEventProcedures(runtime);
  const { listInboxItems, enqueueInboxItem, cancelInboxItem, clearInboxItems } =
    createSessionInboxProcedures(runtime);
  const {
    markSessionRead,
    listSessions,
    getSession,
    updateSession,
    listSessionTurns,
    listSessionResources,
    setApprovalPolicy,
  } = createSessionQueryProcedures(runtime);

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
      const {
        sessionId,
        turns,
        approvals,
        model,
        modelEffort,
        projectId,
        inboxId,
      } = input;
      // The input is a type, not a schema, so check the values here, before the write.
      const approvalPolicy =
        input.approvalPolicy === undefined
          ? undefined
          : approvalPolicySchema.parse(input.approvalPolicy);

      const configured = await settingsService.findConfiguredModel(model);
      if (!configured) {
        throw new ApiError("MODEL_NOT_FOUND", { data: model });
      }

      const effort = acceptedEffort(configured, requestedEffort(modelEffort));

      // Approval resumption continues the existing turn without opening a new user turn or Inbox Item.
      if (approvals?.length) {
        try {
          await agentRunner.resume({
            sessionId,
            approvals,
            model,
            ...(effort === undefined ? {} : { effort }),
          });
        } catch (error) {
          toApiError(error);
        }

        return { accepted: true };
      }

      const lastTurn = turns.at(-1);
      if (!lastTurn) {
        throw new Error("no message.");
      }

      const unsupported = unsupportedInput(
        configured,
        lastTurn as AgentUserTurn
      );
      if (unsupported) {
        throw new ApiError("MODEL_UNSUPPORTED_INPUT", {
          data: { kind: unsupported },
        });
      }

      const existingRow = await store.getSessionById(sessionId);
      const hasActiveRow = existingRow !== null;
      const bot = await botService.resolveBotForRun(
        hasActiveRow ? existingRow.botId : (input.botId ?? DEFAULT_BOT_ID)
      );

      const effectiveProjectId = hasActiveRow
        ? (existingRow.projectId ?? undefined)
        : projectId === null
          ? undefined
          : (projectId ?? bot.defaultProjectId ?? undefined);
      if (!hasActiveRow && effectiveProjectId !== undefined) {
        const project = await projectRepo.findById(effectiveProjectId);
        if (!project) {
          throw new ApiError("PROJECT_NOT_FOUND", {
            data: { projectId: effectiveProjectId },
          });
        }
      }
      const effectiveApprovalPolicy = hasActiveRow
        ? existingRow.approvalPolicy
        : (approvalPolicy ?? bot.defaultApprovalPolicy);

      // Write session row first (idempotent); deleted sessions still throw SESSION_NOT_FOUND (ADR 0022).
      try {
        await agentRunner.createSession({
          sessionId,
          botId: bot.id,
          ...(effectiveProjectId === undefined
            ? {}
            : { projectId: effectiveProjectId }),
          approvalPolicy: effectiveApprovalPolicy,
        });
      } catch (error) {
        toApiError(error);
      }

      // Skip writing a duplicate Inbox Item if the client already enqueued it before sending.
      if (!inboxId) {
        await agentRunner.enqueue({
          sessionId,
          // Client-generated turn id acts as the idempotency key for message retries.
          dedupeKey: lastTurn.id,
          turn: lastTurn as AgentUserTurn,
          model,
          ...(effort === undefined ? {} : { effort }),
          ...(effectiveProjectId === undefined
            ? {}
            : { projectId: effectiveProjectId }),
          mode: "followup",
        });
      } else {
        // Clear pause state and wake the queue for the already-enqueued Inbox Item.
        agentRunner.wakeAfterPause(sessionId);
      }

      return { accepted: true };
    });

  /** Clear in-memory pause state and wake the session Inbox queue. */
  const resumeSession = publicProcedure
    .route({ method: "POST", path: "/sessions/{sessionId}/resume" })
    .input(z.object({ sessionId: z.string() }))
    .handler(({ input }) => {
      agentRunner.wakeAfterPause(input.sessionId);

      return { accepted: true };
    });

  /** Stop the active run on a session, optionally keeping subagents alive. */
  const stopSession = publicProcedure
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
      agentRunner.stop(input.sessionId, {
        subagents: input.keepSubagents === true ? "keep" : "stop",
      })
    );

  const forkSession = publicProcedure
    .route({ method: "POST", path: "/sessions/{sessionId}/fork" })
    .errors({
      SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND,
      MESSAGE_NOT_FOUND: ErrorMap.MESSAGE_NOT_FOUND,
      NOTHING_TO_FORK: ErrorMap.NOTHING_TO_FORK,
    })
    .input(forkSessionSchema)
    .handler(async ({ input }) => {
      try {
        return await agentRunner.fork(input.sessionId, input.messageId);
      } catch (error) {
        toApiError(error);
      }
    });

  /** Compact an idle session's transcript on demand. */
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
    .handler(async ({ input }) => {
      const { sessionId, model } = input;
      const configured = await settingsService.findConfiguredModel(model);
      if (!configured) {
        throw new ApiError("MODEL_NOT_FOUND", { data: model });
      }

      try {
        return await agentRunner.compact(sessionId, { model });
      } catch (error) {
        toApiError(error);
      }
    });

  /** Soft-delete a session (ADR 0022) and release its cached Sandbox handle. */
  const deleteSession = publicProcedure
    .route({ method: "DELETE", path: "/sessions/{sessionId}" })
    .errors({ SESSION_BUSY: ErrorMap.SESSION_BUSY })
    .input(z.object({ sessionId: z.string() }))
    .handler(async ({ input }) => {
      try {
        const { removed } = await agentRunner.delete(input.sessionId);
        if (removed) {
          // Release failure is logged only; the soft-delete already succeeded in SQLite.
          await sandboxes.release(input.sessionId).catch((error: unknown) => {
            logger.warn("[session] failed to release the sandbox", error);
          });
        }
        return { sessionId: input.sessionId, removed };
      } catch (error) {
        toApiError(error);
      }
    });

  return {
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
}
