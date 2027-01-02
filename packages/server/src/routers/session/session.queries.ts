import { type } from "@orpc/server";
import { loadContextFiles } from "@workspace/agent";
import {
  allowRuleSchema,
  DEFAULT_BOT_ID,
  LOCAL_COMPUTER_ID,
} from "@workspace/agent-client";
import type { Sandbox } from "@workspace/sandbox";
import z from "zod";

import { ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";
import { readSessionContextBreakdown } from "../../session/context-breakdown";
import {
  createBotContextSource,
  loadSessionSkillManager,
} from "../../session/directories";
import { encodeSessionCursor } from "../../storage/session-cursor";
import { DEFAULT_SESSION_PAGE_SIZE } from "../../storage/sqlite-store";
import {
  approvalPolicySchema,
  listSessionTranscriptSchema,
  listSessionTurnsSchema,
  listTurnStepsSchema,
} from "./session.schema";

/** Create session query and metadata mutation procedures bound to one server runtime. */
export function createSessionQueryProcedures(runtime: ServerRuntime) {
  const { store, sessionHost, resolveSessionDirectories } = runtime;

  /**
   * Marks the settled delivery a session is showing as read.
   *
   * Transitions `done` -> `idle` and expires pending Outbox items for `done`,
   * `wait_review`, `interrupted`, and `error` sessions while keeping non-`done`
   * session statuses and active `running` sessions intact.
   */
  const markSessionRead = publicProcedure
    .route({ method: "POST", path: "/sessions/{sessionId}/read" })
    .input(z.object({ sessionId: z.string() }))
    .handler(
      async ({ input }) => await sessionHost.markSessionRead(input.sessionId)
    );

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
    .errors({ SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND })
    .input(
      z.object({
        sessionId: z.string(),
        title: z.string().trim().min(1).max(200),
      })
    )
    .handler(
      async ({ input }) =>
        await sessionHost.renameSession(input.sessionId, input.title)
    );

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

  /** Load one page of the IM transcript with surfaced steps and child subagent statuses. */
  const listSessionTranscript = publicProcedure
    .route({ method: "GET", path: "/sessions/{sessionId}/transcript" })
    .input(listSessionTranscriptSchema)
    .handler(async ({ input }) => {
      const session = await store.getSessionById(input.sessionId);
      if (!session) {
        return { items: [], subagentStatuses: {}, hasMore: false };
      }

      return await store.listTranscriptPage({
        sessionId: session.id,
        beforeTurnId: input.beforeTurnId,
        limit: input.limit,
        activeStreamId: session.activeStreamId ?? undefined,
        ...(input.projection === undefined
          ? {}
          : { projection: input.projection }),
      });
    });

  /** Load one page of steps for a turn, defaulting to newest steps first. */
  const listTurnSteps = publicProcedure
    .route({
      method: "GET",
      path: "/sessions/{sessionId}/turns/{turnId}/steps",
    })
    .input(listTurnStepsSchema)
    .handler(async ({ input }) => {
      const session = await store.getSessionById(input.sessionId);
      if (!session) {
        return { steps: [], hasMore: false };
      }

      return await store.listTurnSteps({
        sessionId: session.id,
        turnId: input.turnId,
        beforeStepSeq: input.beforeStepSeq,
        afterStepSeq: input.afterStepSeq,
        limit: input.limit,
      });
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
      const [settings, resolvedPlugins] = await Promise.all([
        runtime.settingsService.getUserSettings(),
        runtime.sessionPluginResolver.resolveForSession({
          sessionId: input.sessionId,
          botId: dirs.bot.id,
          botPlugins: dirs.bot.plugins,
          ...(dirs.hasProject && projectId !== undefined ? { projectId } : {}),
          sessionKind: session?.kind ?? "main",
        }),
      ]);

      let sandbox: Sandbox | undefined;
      let scanProject = dirs.hasProject;

      if (session !== null) {
        try {
          const workspace = await runtime.resolveSessionWorkspace(
            input.sessionId
          );
          ({ sandbox } = workspace);
        } catch {
          // Never fall back to Brain host disk when the session's Computer
          // is unavailable; return Brain-owned skills and context only.
          scanProject = false;
        }
      } else if (dirs.hasProject && projectId !== undefined) {
        const project = await runtime.projectRepo.findById(projectId);
        if (project !== null && project.computerId !== LOCAL_COMPUTER_ID) {
          // Pre-session drafts for Remote Computers cannot probe Brain disk.
          scanProject = false;
        }
      }

      const skillManager = await loadSessionSkillManager(dirs, {
        disabledGlobalSkills: settings.disabledGlobalSkills,
        ...(runtime.skillHomeDir === undefined
          ? {}
          : { homeDir: runtime.skillHomeDir }),
        extraSources: [resolvedPlugins.skillSource],
        scanProject,
        ...(sandbox === undefined ? {} : { sandbox }),
      });

      const context = await loadContextFiles(
        [createBotContextSource(dirs, { scanProject })],
        {
          projectDir: dirs.primaryDir,
          ...(sandbox === undefined ? {} : { sandbox }),
        }
      );

      return { skills: skillManager.listUserAvailableSkills(), context };
    });

  /**
   * The parts that fill the Context Occupancy of one session.
   *
   * The answer is derived on read from the newest readable Step Request and
   * the projected active history. An empty session, a zero footprint, or a
   * legacy record whose bodies are gone answers `null`, and the Composer draws
   * its plain occupancy bar.
   */
  const getContextBreakdown = publicProcedure
    .route({
      method: "GET",
      path: "/sessions/{sessionId}/context-breakdown",
    })
    .input(z.object({ sessionId: z.string() }))
    .handler(async ({ input }) => ({
      breakdown: await readSessionContextBreakdown(
        runtime,
        input.sessionId,
        runtime.pluginModelContext
      ),
    }));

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
    .handler(
      async ({ input }) =>
        await sessionHost.setApprovalPolicy(
          input.sessionId,
          input.approvalPolicy
        )
    );

  const setAllowRules = publicProcedure
    .route({ method: "PUT", path: "/sessions/{sessionId}/allow-rules" })
    .input(
      z.object({
        sessionId: z.string(),
        allowRules: z.array(allowRuleSchema),
      })
    )
    .errors({ SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND })
    .handler(
      async ({ input }) =>
        await sessionHost.setAllowRules(input.sessionId, input.allowRules)
    );

  return {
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
  };
}
