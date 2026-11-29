import type { McpServerConfig } from "@workspace/agent";
import { mcpServerSchema } from "@workspace/agent/mcp";
import { z } from "zod";

import { ApiError } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";

/** Create MCP management procedures bound to one server runtime. */
export function createMcpRouter(runtime: ServerRuntime) {
  const { mcp, settingsService, botService } = runtime;

  /** One row per configured MCP Server: status, tool count, and failure reason. */
  const statuses = publicProcedure
    .route({ method: "GET", path: "/mcp/servers/status" })
    .handler(async () => {
      const settings = await settingsService.getUserSettings();
      return await mcp.statusesWithAuth(settings.mcpServers);
    });

  /** Test connecting once without mutating existing connections. */
  const test = publicProcedure
    .route({ method: "POST", path: "/mcp/servers/test" })
    .input(mcpServerSchema)
    .handler(async ({ input }) => await mcp.manager.test(input));

  async function findServer(id: string): Promise<McpServerConfig> {
    const settings = await settingsService.getUserSettings();
    const server =
      settings.mcpServers.find((row) => row.id === id) ??
      (await botService.findActiveBotMcpServer(id));

    if (server === undefined) {
      throw new ApiError("MCP_SERVER_NOT_FOUND", { data: { id } });
    }

    return server;
  }

  /** Initiate authorization and return either `ready` or an authorization URL. */
  const authorize = publicProcedure
    .route({ method: "POST", path: "/mcp/servers/authorize" })
    .input(z.object({ id: z.string().min(1) }))
    .handler(async ({ input }) => {
      const server = await findServer(input.id);
      return await mcp.manager.authorize(server);
    });

  /** Revoke authorization: clear stored tokens, forget pending flows, and reset connection status. */
  const revoke = publicProcedure
    .route({ method: "POST", path: "/mcp/servers/revoke" })
    .input(z.object({ id: z.string().min(1) }))
    .handler(async ({ input }) => {
      const server = await findServer(input.id);

      await mcp.credentials.deleteAll(server.id);
      mcp.flows.forget(server.id);
      mcp.manager.invalidateServer(server.id, { resetStatus: true });

      return { ok: true };
    });

  return { authorize, revoke, statuses, test };
}
