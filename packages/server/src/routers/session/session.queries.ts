import { type } from "@orpc/server";
import { loadContextFiles } from "@workspace/agent";
import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { SkillManager, SKILL_DIRS } from "@workspace/agent/skill";
import z from "zod";

import { ApiError, ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";
import {
  buildBotSkillLoadOptions,
  createBotContextSource,
} from "../../session/directories";
import { encodeSessionCursor } from "../../storage/session-cursor";
import { DEFAULT_SESSION_PAGE_SIZE } from "../../storage/sqlite-store";
import { approvalPolicySchema, listSessionTurnsSchema } from "./session.schema";

/** Create session query and metadata mutation procedures bound to one server runtime. */
export function createSessionQueryProcedures(runtime: ServerRuntime) {
  const { store, resolveSessionDirectories } = runtime;

  /**
   * Marks the finished turn a session is showing as read.
   *
   * Only transitions `done` -> `idle` so an active `running` turn or settled
   * `canceled`/`error` session is left undisturbed.
   */
  const markSessionRead = publicProcedure
    .route({ method: "POST", path: "/sessions/{sessionId}/read" })
    .input(z.object({ sessionId: z.string() }))
    .handler(async ({ input }) => {
      const updated = await store.markSessionRead(input.sessionId);
      return { sessionId: input.sessionId, updated };
    });

  const listSessions = publicProcedure
    .route({ method: "GET", path: "/sessions" })
    .input(
      type<{
        cursor?: string;
        limit?: number;
        direction?: "asc" | "desc";
        /** Filter to one Project when provided. */
        projectId?: string;
        /** Filter to one Bot when provided. */
        botId?: string;
      }>()
    )
    .handler(async ({ input }) => {
      const { cursor, limit, direction, projectId, botId } = input;
      const pageSize = limit ?? DEFAULT_SESSION_PAGE_SIZE;
      const sessions = await store.listSessions({
        cursor,
        limit: pageSize,
        direction,
        kind: "main",
        projectId,
        botId,
      });
      // Compute keyset cursor on the server from the full (updatedAt, id) sort key.
      const last = sessions.at(-1);
      const nextCursor =
        sessions.length < pageSize || last === undefined
          ? undefined
          : encodeSessionCursor(last);
      return { sessions, nextCursor };
    });

  const getSession = publicProcedure
    .route({ method: "GET", path: "/sessions/{sessionId}" })
    .input(z.object({ sessionId: z.string() }))
    .handler(async ({ input }) => {
      const { sessionId } = input;
      const session = await store.getSessionById(sessionId);
      return { session };
    });

  // PUT /sessions/{sessionId} — rename a session
  const updateSession = publicProcedure
    .route({ method: "PUT", path: "/sessions/{sessionId}" })
    .input(
      z.object({
        sessionId: z.string(),
        title: z.string().trim().min(1).max(200),
      })
    )
    .handler(async ({ input }) => {
      const { sessionId, title } = input;

      const existing = await store.getSessionById(sessionId);
      if (!existing) {
        throw new ApiError("SESSION_NOT_FOUND", { data: { sessionId } });
      }

      const updated = await store.updateSessionById(sessionId, title);
      return { sessionId, title, updated };
    });

  const listSessionTurns = publicProcedure
    .route({ method: "GET", path: "/sessions/{sessionId}/turns" })
    .input(listSessionTurnsSchema)
    .handler(async ({ input }) => {
      const { sessionId } = input;

      const session = await store.getSessionById(sessionId);

      if (!session) {
        return [];
      }

      const activeBranchTurns = await store.getBranchTurns(session.id, {
        activeStreamId: session.activeStreamId ?? undefined,
      });

      return activeBranchTurns.map((message) => message.content);
    });

  const listSessionResources = publicProcedure
    .route({ method: "GET", path: "/sessions/{sessionId}/resources" })
    .input(
      z.object({
        sessionId: z.string(),
        botId: z.string().min(1).optional(),
        projectId: z.string().min(1).optional(),
      })
    )
    .handler(async ({ input }) => {
      const session = await store.getSessionById(input.sessionId);
      const botId = session?.botId ?? input.botId ?? DEFAULT_BOT_ID;
      const projectId = session
        ? (session.projectId ?? undefined)
        : input.projectId;
      const dirs = await resolveSessionDirectories({ botId, projectId });

      const skillManager = new SkillManager({ dirs: SKILL_DIRS });
      await skillManager.loadSkills(buildBotSkillLoadOptions(dirs));

      const context = await loadContextFiles([createBotContextSource(dirs)], {
        projectDir: dirs.primaryDir,
      });

      return { skills: skillManager.listUserAvailableSkills(), context };
    });

  /**
   * Change the Approval Policy of a session.
   *
   * Updates only the persisted column; the next Run assembles with the new value.
   */
  const setApprovalPolicy = publicProcedure
    .route({ method: "PUT", path: "/sessions/{sessionId}/approval-policy" })
    .input(
      z.object({
        sessionId: z.string(),
        approvalPolicy: approvalPolicySchema,
      })
    )
    .errors({ SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND })
    .handler(async ({ input }) => {
      const { sessionId, approvalPolicy } = input;

      const existing = await store.getSessionById(sessionId);
      if (!existing) {
        throw new ApiError("SESSION_NOT_FOUND", { data: { sessionId } });
      }

      await store.setSessionApprovalPolicy(sessionId, approvalPolicy);

      return { sessionId, approvalPolicy };
    });

  return {
    markSessionRead,
    listSessions,
    getSession,
    updateSession,
    listSessionTurns,
    listSessionResources,
    setApprovalPolicy,
  };
}
