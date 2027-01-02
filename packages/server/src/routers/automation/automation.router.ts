import z from "zod";

import { ApiError, ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";
import type { AutomationStore } from "../../storage/automation-store";
import {
  AutomationModelRequiredError,
  AutomationNotFoundError,
  AutomationWindowInvalidError,
} from "../../storage/automation-store";
import {
  automationCreateSchema,
  automationUpdateSchema,
} from "./automation.schema";

/** One Automation, or the refusal every path and body goes through. */
async function requireAutomation(store: AutomationStore, automationId: string) {
  const automation = await store.get(automationId);

  if (automation === null) {
    throw new ApiError("AUTOMATION_NOT_FOUND", { data: { automationId } });
  }

  return automation;
}

/**
 * Map the store's own refusals to API codes.
 *
 * The client reads these: a missing row is a 404, and a row that could never run is
 * a 400 that names the reason instead of an internal error.
 */
function asApiError(error: unknown): never {
  if (error instanceof AutomationNotFoundError) {
    throw new ApiError("AUTOMATION_NOT_FOUND", {
      data: { automationId: error.automationId },
    });
  }
  if (error instanceof AutomationModelRequiredError) {
    throw new ApiError("AUTOMATION_MODEL_REQUIRED", {
      data: { botId: error.botId },
    });
  }
  if (error instanceof AutomationWindowInvalidError) {
    throw new ApiError("AUTOMATION_WINDOW_INVALID", {
      data: { endsAt: error.endsAt, startsAt: error.startsAt },
    });
  }

  throw error;
}

/** Create Automation procedures bound to one server runtime. */
export function createAutomationRouter(runtime: ServerRuntime) {
  const {
    automationStore,
    automationScheduler,
    automationService,
    settingsService,
  } = runtime;

  /** All Automations, newest change first. */
  const list = publicProcedure
    .route({ method: "GET", path: "/automations" })
    .input(z.object({ botId: z.string().optional() }).optional())
    .handler(async ({ input }) => ({
      automations: await automationStore.list(
        input?.botId === undefined ? {} : { botId: input.botId }
      ),
    }));

  /** The sidebar folders: Automations that have at least one run. */
  const folders = publicProcedure
    .route({ method: "GET", path: "/automations/folders" })
    .handler(async () => ({ folders: await automationStore.folders() }));

  /** The badge: waiting approvals first, then unread runs. */
  const badge = publicProcedure
    .route({ method: "GET", path: "/automations/badge" })
    .handler(async () => await automationStore.badge());

  /** Read-only diagnostics of the scan loop and the effective Time Zone. */
  const state = publicProcedure
    .route({ method: "GET", path: "/automations/state" })
    .handler(async () => ({
      ...(await automationScheduler.state()),
      timeZone: await settingsService.resolveTimeZone(),
    }));

  /** One Automation. */
  const get = publicProcedure
    .route({ method: "GET", path: "/automations/{automationId}" })
    .input(z.object({ automationId: z.string() }))
    .handler(async ({ input }) => ({
      automation: await requireAutomation(automationStore, input.automationId),
    }));

  /** The run sessions of one Automation, newest activity first. */
  const listSessions = publicProcedure
    .route({ method: "GET", path: "/automations/{automationId}/sessions" })
    .input(z.object({ automationId: z.string() }))
    .handler(async ({ input }) => ({
      sessions: await automationStore.sessions(input.automationId),
    }));

  const create = publicProcedure
    .route({ method: "POST", path: "/automations" })
    .errors({ COMPUTER_NOT_FOUND: ErrorMap.COMPUTER_NOT_FOUND })
    .input(automationCreateSchema)
    .handler(async ({ input }) => {
      if (
        (input.projectId === null || input.projectId === undefined) &&
        typeof input.computerId === "string"
      ) {
        await runtime.computerService.requireComputer(input.computerId);
      }

      try {
        return {
          automation: await automationStore.create({
            botId: input.botId,
            prompt: input.prompt,
            recurrence: input.recurrence,
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.projectId === undefined
              ? {}
              : { projectId: input.projectId }),
            ...(input.computerId === undefined
              ? {}
              : { computerId: input.computerId }),
            ...(input.model === undefined ? {} : { model: input.model }),
            ...(input.modelEffort === undefined
              ? {}
              : { modelEffort: input.modelEffort }),
            ...(input.approvalPolicy === undefined
              ? {}
              : { approvalPolicy: input.approvalPolicy }),
            ...(input.outputMode === undefined
              ? {}
              : { outputMode: input.outputMode }),
            ...(input.startsAt === undefined
              ? {}
              : { startsAt: input.startsAt }),
            ...(input.endsAt === undefined ? {} : { endsAt: input.endsAt }),
            ...(input.runGuard === undefined
              ? {}
              : { runGuard: input.runGuard }),
          }),
        };
      } catch (error) {
        return asApiError(error);
      }
    });

  const update = publicProcedure
    .route({ method: "PATCH", path: "/automations/{automationId}" })
    .errors({ COMPUTER_NOT_FOUND: ErrorMap.COMPUTER_NOT_FOUND })
    .input(automationUpdateSchema.extend({ automationId: z.string() }))
    .handler(async ({ input }) => {
      const { automationId, ...patch } = input;
      const existing = await requireAutomation(automationStore, automationId);
      const effectiveProjectId =
        patch.projectId === undefined ? existing.projectId : patch.projectId;
      if (effectiveProjectId === null && typeof patch.computerId === "string") {
        await runtime.computerService.requireComputer(patch.computerId);
      }

      try {
        return {
          automation: await automationStore.update(automationId, patch),
        };
      } catch (error) {
        return asApiError(error);
      }
    });

  /**
   * Delete one Automation and its runs through the Delete Session lifecycle.
   *
   * The answer lists the sessions that went with it, so no separate run query
   * can disagree with what the deletion actually removed.
   */
  const remove = publicProcedure
    .route({ method: "DELETE", path: "/automations/{automationId}" })
    .input(z.object({ automationId: z.string() }))
    .handler(async ({ input }) => {
      const result = await automationService.deleteAutomation(
        input.automationId
      );

      if (!result.deleted) {
        throw new ApiError("AUTOMATION_NOT_FOUND", {
          data: { automationId: input.automationId },
        });
      }

      return result;
    });

  /**
   * Fire one Automation now, without moving its cadence.
   *
   * The answer says whether the firing started a run or was skipped because the
   * previous one still runs: the interface tells the Operator instead of showing
   * a silent no-op.
   */
  const runNow = publicProcedure
    .route({ method: "POST", path: "/automations/{automationId}/run" })
    .input(z.object({ automationId: z.string() }))
    .handler(async ({ input }) => {
      try {
        const fired = await automationStore.runNow(input.automationId);

        if (fired.sessionId !== null) {
          runtime.agentRunner.wake(fired.sessionId);
        }

        return fired;
      } catch (error) {
        return asApiError(error);
      }
    });

  return {
    list,
    folders,
    badge,
    state,
    get,
    sessions: listSessions,
    create,
    update,
    remove,
    runNow,
  };
}
