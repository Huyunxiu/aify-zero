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
  bindingId: z.string().min(1).optional(),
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
  bindingId: z.string().min(1).optional(),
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
      if (input.sessionId !== undefined && input.bindingId === undefined) {
        const allowedViews = await pluginCanvasService.listSessionViews(
          input.sessionId
        );
        const permitted = allowedViews.some(
          (view) =>
            view.slot === "panelTab" &&
            view.canonicalId === input.canonicalId &&
            view.viewId === input.viewId
        );
        if (!permitted) {
          throw new ApiError("PLUGIN_NOT_FOUND", {
            data: { installId: `${input.canonicalId}:${input.viewId}` },
          });
        }
      }

      const useProxyWrapper = Boolean(runtime.env.AIFY_SANDBOX_ORIGIN);
      const ancestorSessionIds =
        input.sessionId === undefined
          ? []
          : await runtime.store.listAncestorSessionIds(input.sessionId);
      let htmlContent: string | undefined;
      let serverOrigin: string | undefined;
      const snapshot =
        input.bindingId !== undefined &&
        input.sessionId !== undefined &&
        input.snapshotId !== undefined
          ? pluginCanvasService.getToolSnapshot(
              input.sessionId,
              input.snapshotId,
              ancestorSessionIds
            )
          : null;
      const resourceUri =
        snapshot?.canonicalId === target.canonicalId &&
        snapshot.viewId === target.viewId
          ? (snapshot.resourceUri ?? target.resourceUri)
          : target.resourceUri;

      if (resourceUri !== undefined) {
        await runtime.ensureBuiltInMcpServer?.(
          target.canonicalId,
          target.serverKey,
          input.sessionId
        );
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
              const resource = await lease.readResource(resourceUri);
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

      const ticketInput = {
        canonicalId: input.canonicalId,
        viewId: input.viewId,
        ...(input.approvedDomains === undefined
          ? {}
          : { approvedDomains: input.approvedDomains }),
        ...(htmlContent === undefined ? {} : { htmlContent }),
        ...(serverOrigin === undefined ? {} : { serverOrigin }),
        useProxyWrapper,
      };
      const minted =
        input.bindingId === undefined && input.sessionId !== undefined
          ? await pluginCanvasService.createPanelTabTicket({
              ...ticketInput,
              sessionId: input.sessionId,
            })
          : pluginCanvasService.createRenderTicket({
              ...ticketInput,
              ...(input.sessionId === undefined
                ? {}
                : { sessionId: input.sessionId, ancestorSessionIds }),
              ...(input.snapshotId === undefined
                ? {}
                : { snapshotId: input.snapshotId }),
              ...(input.bindingId === undefined
                ? {}
                : { bindingId: input.bindingId }),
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
      const {
        bindingAuthority,
        canonicalId: _canonicalId,
        viewId: _viewId,
        rootPath: _rootPath,
        serverKey: _serverKey,
        installId: _installId,
        resourceUri: _resourceUri,
        allowedTools: _allowedTools,
        csp: _csp,
        permissions: _permissions,
        ...publicTicket
      } = minted;
      void _canonicalId;
      void _viewId;
      void _rootPath;
      void _serverKey;
      void _installId;
      void _resourceUri;
      void _allowedTools;
      void _csp;
      void _permissions;
      if (
        minted.bindingAuthority.split(":")[1] &&
        minted.renderUrl.startsWith("/")
      ) {
        const bound = pluginCanvasService.getRenderAuthority(bindingAuthority);
        if (bound !== undefined) {
          runtime.bindRenderAuthority(minted.ticket, {
            sessionId: bound.sessionId,
            canonicalId: bound.canonicalId,
            viewId: bound.viewId,
            ...(bound.snapshotId === undefined
              ? {}
              : { snapshotId: bound.snapshotId }),
            ...(bound.rootPath === undefined
              ? {}
              : { rootPath: bound.rootPath }),
            ...(minted.serverKey === undefined
              ? {}
              : { serverKey: minted.serverKey }),
            entry: minted.entry,
            trust: minted.trust,
            ...(minted.resourceUri === undefined
              ? {}
              : { resourceUri: minted.resourceUri }),
            ...(minted.allowedTools === undefined
              ? {}
              : { allowedTools: minted.allowedTools }),
            ...(minted.csp === undefined ? {} : { csp: minted.csp }),
            ...(minted.permissions === undefined
              ? {}
              : { permissions: minted.permissions }),
          });
        }
      }
      return {
        ...publicTicket,
        ...(bindingAuthority.endsWith(":")
          ? {}
          : { bindingId: bindingAuthority }),
        renderUrl: sandboxOrigin
          ? `${sandboxOrigin}${publicTicket.renderUrl}`
          : publicTicket.renderUrl,
      };
    });

  const getToolSnapshot = publicProcedure
    .route({ method: "GET", path: "/plugins/canvas/snapshot" })
    .errors({ BAD_REQUEST: ErrorMap.BAD_REQUEST })
    .input(getToolSnapshotInputSchema)
    .handler(async ({ input }) => {
      const snapshot = pluginCanvasService.getToolSnapshot(
        input.sessionId,
        input.snapshotId,
        await runtime.store.listAncestorSessionIds(input.sessionId)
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
      await runtime.ensureBuiltInMcpServer?.(
        input.canonicalId,
        input.serverKey,
        input.sessionId
      );
      const res = await pluginCanvasService.callViewTool({
        ...(input.sessionId === undefined
          ? {}
          : { sessionId: input.sessionId }),
        canonicalId: input.canonicalId,
        viewId: input.viewId,
        ...(input.serverKey === undefined
          ? {}
          : { serverKey: input.serverKey }),
        ...(input.bindingId === undefined
          ? {}
          : { bindingId: input.bindingId }),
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
