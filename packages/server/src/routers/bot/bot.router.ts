import { ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";
import {
  botIdInputSchema,
  botMemoryConsolidationsInputSchema,
  botMemoryFileInputSchema,
  botMemoryWriteInputSchema,
  createBotInputSchema,
  deleteBotInputSchema,
  testBotMcpInputSchema,
  updateBotInputSchema,
} from "./bot.schema";

/** Create Bot procedures bound to one server runtime. */
export function createBotRouter(runtime: ServerRuntime) {
  const { botService, botMemoryService } = runtime;

  const list = publicProcedure
    .route({ method: "GET", path: "/bots" })
    .handler(async () => ({ bots: await botService.listBots() }));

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
      PROJECT_NOT_FOUND: ErrorMap.PROJECT_NOT_FOUND,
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
      PROJECT_NOT_FOUND: ErrorMap.PROJECT_NOT_FOUND,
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

  const memoryState = publicProcedure
    .route({ method: "GET", path: "/bots/{botId}/memory" })
    .errors({ BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND })
    .input(botIdInputSchema)
    .handler(async ({ input }) => await botMemoryService.state(input.botId));

  const memoryFile = publicProcedure
    .route({ method: "GET", path: "/bots/{botId}/memory/file" })
    .errors({
      BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND,
      MEMORY_FILE_NOT_FOUND: ErrorMap.MEMORY_FILE_NOT_FOUND,
      MEMORY_FILE_INVALID: ErrorMap.MEMORY_FILE_INVALID,
    })
    .input(botMemoryFileInputSchema)
    .handler(
      async ({ input }) =>
        await botMemoryService.readFile(input.botId, input.path)
    );

  const writeMemoryFile = publicProcedure
    .route({ method: "PUT", path: "/bots/{botId}/memory/file" })
    .errors({
      BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND,
      MEMORY_FILE_INVALID: ErrorMap.MEMORY_FILE_INVALID,
    })
    .input(botMemoryWriteInputSchema)
    .handler(
      async ({ input }) =>
        await botMemoryService.writeFile(input.botId, input.path, input.content)
    );

  const deleteMemoryFile = publicProcedure
    .route({ method: "DELETE", path: "/bots/{botId}/memory/file" })
    .errors({
      BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND,
      MEMORY_FILE_NOT_FOUND: ErrorMap.MEMORY_FILE_NOT_FOUND,
      MEMORY_FILE_INVALID: ErrorMap.MEMORY_FILE_INVALID,
    })
    .input(botMemoryFileInputSchema)
    .handler(
      async ({ input }) =>
        await botMemoryService.deleteFile(input.botId, input.path)
    );

  const consolidateMemory = publicProcedure
    .route({ method: "POST", path: "/bots/{botId}/memory/consolidations" })
    .errors({
      BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND,
      MODEL_NOT_FOUND: ErrorMap.MODEL_NOT_FOUND,
      MEMORY_CONSOLIDATION_BUSY: ErrorMap.MEMORY_CONSOLIDATION_BUSY,
    })
    .input(botIdInputSchema)
    .handler(async ({ input }) => ({
      run: await botMemoryService.triggerConsolidation(input.botId),
    }));

  const listConsolidations = publicProcedure
    .route({ method: "GET", path: "/bots/{botId}/memory/consolidations" })
    .errors({ BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND })
    .input(botMemoryConsolidationsInputSchema)
    .handler(async ({ input }) => ({
      runs: await botMemoryService.listConsolidations(
        input.botId,
        input.limit ?? 20
      ),
    }));

  return {
    list,
    get,
    memoryState,
    memoryFile,
    writeMemoryFile,
    deleteMemoryFile,
    consolidateMemory,
    listConsolidations,
    delegationCandidates,
    create,
    update,
    delete: remove,
    listSkills,
    mcpStatuses,
    testMcp,
  };
}
