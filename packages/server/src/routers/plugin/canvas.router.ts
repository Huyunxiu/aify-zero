import { z } from "zod";

import { ApiError, ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import { resolvePluginViewMcpServer } from "../../plugin/canvas/tool-authorization";
import type { ServerRuntime } from "../../runtime";

const listSessionViewsInputSchema = z.object({
  sessionId: z.string().min(1),
});

const createRenderTicketInputSchema = z.object({
  sessionId: z.string().min(1).optional(),
  canonicalId: z.string().min(1),
  viewId: z.string().min(1),
  snapshotId: z.string().min(1).optional(),
  approvedDomains: z.array(z.string().min(1)).optional(),
});

const getToolSnapshotInputSchema = z.object({
  sessionId: z.string().min(1),
  snapshotId: z.string().min(1),
});

const callViewToolInputSchema = z.object({
  sessionId: z.string().min(1).optional(),
  canonicalId: z.string().min(1),
  viewId: z.string().min(1),
  serverKey: z.string().min(1).optional(),
  toolName: z.string().min(1),
  input: z.record(z.string(), z.unknown()).default({}),
});

const updateModelContextInputSchema = z.object({
  sessionId: z.string().min(1),
  viewKey: z.string().min(1).max(256),
  canonicalId: z.string().min(1).max(128).optional(),
  title: z.string().min(1).max(120),
  content: z.string(),
});

const listModelContextInputSchema = z.object({
  sessionId: z.string().min(1),
});

const clearModelContextInputSchema = z.object({
  sessionId: z.string().min(1),
  viewKey: z.string().min(1).optional(),
});

/** Create authenticated oRPC procedures for the Plugin Canvas (`plugin.canvas.*`). */
export function createPluginCanvasRouter(runtime: ServerRuntime) {
  const { pluginCanvasService } = runtime;

  const listSessionViews = publicProcedure
    .route({ method: "GET", path: "/plugins/canvas/session-views" })
    .input(listSessionViewsInputSchema)
    .handler(async ({ input }) => ({
      items: await pluginCanvasService.listSessionViews(input.sessionId),
    }));

  const listOperatorPages = publicProcedure
    .route({ method: "GET", path: "/plugins/canvas/pages" })
    .handler(() => ({
      items: pluginCanvasService.listOperatorPages(),
    }));

  const createRenderTicket = publicProcedure
    .route({ method: "POST", path: "/plugins/canvas/render-ticket" })
    .errors({
      BAD_REQUEST: ErrorMap.BAD_REQUEST,
      PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND,
    })
    .input(createRenderTicketInputSchema)
    .handler(async ({ input }) => {
      const target = pluginCanvasService.resolveViewTarget({
        ...(input.sessionId === undefined
          ? {}
          : { sessionId: input.sessionId }),
        canonicalId: input.canonicalId,
        viewId: input.viewId,
        ...(input.snapshotId === undefined
          ? {}
          : { snapshotId: input.snapshotId }),
      });
      if (!target) {
        throw new ApiError("PLUGIN_NOT_FOUND", {
          data: { installId: `${input.canonicalId}:${input.viewId}` },
        });
      }

      const useProxyWrapper = Boolean(runtime.env.AIFY_SANDBOX_ORIGIN);
      let htmlContent: string | undefined;
      let serverOrigin: string | undefined;

      if (target.resourceUri !== undefined) {
        const targetServer = resolvePluginViewMcpServer(
          runtime.mcpHost.manager,
          target.canonicalId,
          target.serverKey
        );
        if (targetServer) {
          if (targetServer.transport.type !== "stdio") {
            try {
              serverOrigin = new URL(targetServer.transport.url).origin;
            } catch {
              serverOrigin = undefined;
            }
          }
          const lease = await runtime.mcpHost.manager.acquire(targetServer);
          try {
            if (lease.status === "ready" && lease.readResource) {
              const resource = await lease.readResource(target.resourceUri);
              const first = (
                resource.contents as readonly Record<string, unknown>[]
              ).find(
                (item): item is { uri: string; text: string } =>
                  typeof item.text === "string"
              );
              if (first) {
                htmlContent = first.text;
              }
            }
          } finally {
            lease.release();
          }
        }
      }

      const minted = pluginCanvasService.createRenderTicket({
        ...(input.sessionId === undefined
          ? {}
          : { sessionId: input.sessionId }),
        canonicalId: input.canonicalId,
        viewId: input.viewId,
        ...(input.snapshotId === undefined
          ? {}
          : { snapshotId: input.snapshotId }),
        ...(input.approvedDomains === undefined
          ? {}
          : { approvedDomains: input.approvedDomains }),
        ...(htmlContent === undefined ? {} : { htmlContent }),
        ...(serverOrigin === undefined ? {} : { serverOrigin }),
        useProxyWrapper,
      });
      if (!minted) {
        throw new ApiError("PLUGIN_NOT_FOUND", {
          data: { installId: `${input.canonicalId}:${input.viewId}` },
        });
      }
      const sandboxOrigin = runtime.env.AIFY_SANDBOX_ORIGIN?.replace(
        /\/+$/u,
        ""
      );
      return {
        ...minted,
        renderUrl: sandboxOrigin
          ? `${sandboxOrigin}${minted.renderUrl}`
          : minted.renderUrl,
      };
    });

  const getToolSnapshot = publicProcedure
    .route({ method: "GET", path: "/plugins/canvas/snapshot" })
    .errors({ BAD_REQUEST: ErrorMap.BAD_REQUEST })
    .input(getToolSnapshotInputSchema)
    .handler(({ input }) => {
      const snapshot = pluginCanvasService.getToolSnapshot(
        input.sessionId,
        input.snapshotId
      );
      if (!snapshot) {
        throw new ApiError("BAD_REQUEST", {
          message: "Plugin view snapshot not found.",
        });
      }
      return snapshot;
    });

  const callViewTool = publicProcedure
    .route({ method: "POST", path: "/plugins/canvas/call-tool" })
    .errors({ BAD_REQUEST: ErrorMap.BAD_REQUEST })
    .input(callViewToolInputSchema)
    .handler(async ({ input }) => {
      const res = await pluginCanvasService.callViewTool({
        ...(input.sessionId === undefined
          ? {}
          : { sessionId: input.sessionId }),
        canonicalId: input.canonicalId,
        viewId: input.viewId,
        ...(input.serverKey === undefined
          ? {}
          : { serverKey: input.serverKey }),
        toolName: input.toolName,
        args: input.input,
      });
      if (!res.ok) {
        throw new ApiError("BAD_REQUEST", {
          message: res.message,
        });
      }
      return res.result;
    });

  const updateModelContext = publicProcedure
    .route({ method: "POST", path: "/plugins/canvas/model-context" })
    .errors({ BAD_REQUEST: ErrorMap.BAD_REQUEST })
    .input(updateModelContextInputSchema)
    .handler(({ input }) => {
      const res = pluginCanvasService.updateModelContext(input);
      if (!res.ok) {
        throw new ApiError("BAD_REQUEST", {
          message: res.message,
        });
      }
      return res.entry;
    });

  const listModelContext = publicProcedure
    .route({ method: "GET", path: "/plugins/canvas/model-context" })
    .input(listModelContextInputSchema)
    .handler(({ input }) => ({
      items: pluginCanvasService.listModelContext(input.sessionId),
    }));

  const clearModelContext = publicProcedure
    .route({ method: "DELETE", path: "/plugins/canvas/model-context" })
    .input(clearModelContextInputSchema)
    .handler(({ input }) => {
      pluginCanvasService.clearModelContext(input.sessionId, input.viewKey);
      return { ok: true };
    });

  return {
    listSessionViews,
    listOperatorPages,
    createRenderTicket,
    getToolSnapshot,
    callViewTool,
    updateModelContext,
    listModelContext,
    clearModelContext,
  };
}
