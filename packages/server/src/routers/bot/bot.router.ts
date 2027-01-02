import { ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";
import {
  botIdInputSchema,
  createBotInputSchema,
  deleteBotInputSchema,
  testBotMcpInputSchema,
  updateBotGlobalMcpInputSchema,
  updateBotInputSchema,
} from "./bot.schema";

/** Create Bot procedures bound to one server runtime. */
export function createBotRouter(runtime: ServerRuntime) {
  const { botService } = runtime;

  const list = publicProcedure
    .route({ method: "GET", path: "/bots" })
    .handler(async () => ({ bots: await botService.listBots() }));

  const listCapabilityAssignments = publicProcedure
    .route({ method: "GET", path: "/bots/capability-assignments" })
    .handler(async () => ({
      bots: await botService.listCapabilityAssignments(),
    }));

  const get = publicProcedure
    .route({ method: "GET", path: "/bots/{botId}" })
    .errors({ BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND })
    .input(botIdInputSchema)
    .handler(async ({ input }) => ({
      bot: await botService.getBot(input.botId),
    }));

  const delegationCandidates = publicProcedure
    .route({ method: "GET", path: "/bots/{botId}/delegation/candidates" })
    .errors({ BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND })
    .input(botIdInputSchema)
    .handler(async ({ input }) => ({
      bots: await botService.listDelegationCandidates(input.botId),
    }));

  const create = publicProcedure
    .route({ method: "POST", path: "/bots" })
    .errors({
      COMPUTER_NOT_FOUND: ErrorMap.COMPUTER_NOT_FOUND,
      MCP_SERVER_DUPLICATE: ErrorMap.MCP_SERVER_DUPLICATE,
    })
    .input(createBotInputSchema)
    .handler(async ({ input }) => ({
      bot: await botService.createBot(input),
    }));

  const update = publicProcedure
    .route({ method: "PUT", path: "/bots/{botId}" })
    .errors({
      BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND,
      COMPUTER_NOT_FOUND: ErrorMap.COMPUTER_NOT_FOUND,
      MCP_SERVER_DUPLICATE: ErrorMap.MCP_SERVER_DUPLICATE,
    })
    .input(updateBotInputSchema)
    .handler(async ({ input }) => ({
      bot: await botService.updateBot(input),
    }));

  const remove = publicProcedure
    .route({ method: "DELETE", path: "/bots/{botId}" })
    .errors({
      BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND,
      BOT_BUSY: ErrorMap.BOT_BUSY,
      CANNOT_DELETE_DEFAULT_BOT: ErrorMap.CANNOT_DELETE_DEFAULT_BOT,
    })
    .input(deleteBotInputSchema)
    .handler(async ({ input }) => await botService.deleteBot(input));

  const listSkills = publicProcedure
    .route({ method: "GET", path: "/bots/{botId}/skills" })
    .errors({ BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND })
    .input(botIdInputSchema)
    .handler(async ({ input }) => await botService.listBotSkills(input.botId));

  const mcpStatuses = publicProcedure
    .route({ method: "GET", path: "/bots/{botId}/mcp/status" })
    .errors({ BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND })
    .input(botIdInputSchema)
    .handler(
      async ({ input }) => await botService.getBotMcpStatuses(input.botId)
    );

  const testMcp = publicProcedure
    .route({ method: "POST", path: "/bots/{botId}/mcp/test" })
    .errors({ BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND })
    .input(testBotMcpInputSchema)
    .handler(
      async ({ input }) =>
        await botService.testBotMcp(input.botId, input.server)
    );

  const updateGlobalMcp = publicProcedure
    .route({ method: "PUT", path: "/bots/{botId}/mcp/global" })
    .errors({
      BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND,
      MCP_SERVER_DUPLICATE: ErrorMap.MCP_SERVER_DUPLICATE,
    })
    .input(updateBotGlobalMcpInputSchema)
    .handler(
      async ({ input }) =>
        await botService.updateBotGlobalMcp({
          botId: input.botId,
          globalMode: input.globalMode,
          globalServerIds: input.globalServerIds,
        })
    );

  return {
    list,
    listCapabilityAssignments,
    get,
    delegationCandidates,
    create,
    update,
    updateGlobalMcp,
    delete: remove,
    listSkills,
    mcpStatuses,
    testMcp,
  };
}
