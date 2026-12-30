import { ORPCError } from "@orpc/server";
import {
  ACTION_CATEGORIES,
  TRACE_SPAN_SORT_BY,
  TRACE_SPAN_STATUSES,
} from "@workspace/agent-client";
import z from "zod";

import { ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";

const actionCategorySchema = z.enum(ACTION_CATEGORIES);
const spanStatusSchema = z.enum(TRACE_SPAN_STATUSES);
const sortBySchema = z.enum(TRACE_SPAN_SORT_BY);

/** Create read-only Trace overview, query, and span detail procedures. */
export function createSessionTraceProcedures(runtime: ServerRuntime) {
  const { traceQueryService } = runtime;

  const getTraceOverview = publicProcedure
    .route({ method: "GET", path: "/sessions/{sessionId}/trace/overview" })
    .errors({ SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND })
    .input(
      z.object({
        sessionId: z.string().min(1),
        includeSubagents: z.boolean().optional(),
      })
    )
    .handler(async ({ input }) => {
      const overview = await traceQueryService.getOverview({
        sessionId: input.sessionId,
        ...(input.includeSubagents === undefined
          ? {}
          : { includeSubagents: input.includeSubagents }),
      });
      if (overview === null) {
        throw new ORPCError("SESSION_NOT_FOUND", {
          data: { sessionId: input.sessionId },
        });
      }
      return overview;
    });

  const queryTraceSpans = publicProcedure
    .route({ method: "GET", path: "/sessions/{sessionId}/trace/spans" })
    .errors({ SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND })
    .input(
      z.object({
        sessionId: z.string().min(1),
        turnId: z.string().min(1).optional(),
        includeSubagents: z.boolean().optional(),
        kinds: z.array(z.string().min(1)).optional(),
        actionCategories: z.array(actionCategorySchema).optional(),
        toolNames: z.array(z.string().min(1)).optional(),
        entityKind: z.string().min(1).optional(),
        statuses: z.array(spanStatusSchema).optional(),
        minDurationMs: z.number().min(0).optional(),
        minTokens: z.number().min(0).optional(),
        search: z.string().min(1).optional(),
        sortBy: sortBySchema.optional(),
        cursor: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(300).optional(),
      })
    )
    .handler(async ({ input }) => {
      const page = await traceQueryService.querySpans(input);
      if (page === null) {
        throw new ORPCError("SESSION_NOT_FOUND", {
          data: { sessionId: input.sessionId },
        });
      }
      return page;
    });

  const getTraceSpanDetail = publicProcedure
    .route({
      method: "GET",
      path: "/sessions/{sessionId}/trace/spans/{spanId}",
    })
    .errors({ SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND })
    .input(
      z.object({
        sessionId: z.string().min(1),
        spanId: z.string().min(1),
        includeRequestBodies: z.boolean().optional(),
        maxChars: z.number().int().min(200).max(32_000).optional(),
      })
    )
    .handler(async ({ input }) => {
      const detail = await traceQueryService.getSpanDetail(input);
      if (detail === null) {
        throw new ORPCError("SESSION_NOT_FOUND", {
          data: { sessionId: input.sessionId },
        });
      }
      return detail;
    });

  const listRecentTraceSessions = publicProcedure
    .route({ method: "GET", path: "/sessions/trace/recent" })
    .input(
      z.object({
        limit: z.number().int().min(1).max(50).optional(),
      })
    )
    .handler(async ({ input }) => ({
      sessions: await traceQueryService.listRecentSessions(input),
    }));

  return {
    getTraceOverview,
    queryTraceSpans,
    getTraceSpanDetail,
    listRecentTraceSessions,
  };
}
