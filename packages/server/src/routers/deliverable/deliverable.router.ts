import path from "node:path";

/**
 * Kernel Deliverable (`Outputs`) procedures: list, inspect, archive, delete,
 * restore, local open, and read-only static HTML Sandbox Proxy tickets.
 */
import { ApiError, ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";
import { resolveRegularFile } from "../workspace/workspace.paths";
import {
  archiveDeliverableInput,
  createStaticHtmlPreviewTicketInput,
  deleteDeliverableInput,
  deleteDeliverableRevisionInput,
  getDeliverableInput,
  listSessionDeliverablesInput,
  prepareLocalOpenDeliverableInput,
  restoreDeliverableInput,
} from "./deliverable.schema";

/** Create Deliverable oRPC procedures bound to one server runtime. */
export function createDeliverableRouter(runtime: ServerRuntime) {
  const list = publicProcedure
    .route({ method: "GET", path: "/deliverables" })
    .input(listSessionDeliverablesInput)
    .handler(async ({ input }) => ({
      deliverables: await runtime.deliverableStore.listSessionDeliverables(
        input.sessionId,
        input.includeArchived === undefined
          ? undefined
          : { includeArchived: input.includeArchived }
      ),
    }));

  const get = publicProcedure
    .route({ method: "GET", path: "/deliverables/{deliverableId}" })
    .input(getDeliverableInput)
    .handler(
      async ({ input }) =>
        await runtime.deliverableStore.getDetail(input.deliverableId)
    );

  const archive = publicProcedure
    .route({ method: "POST", path: "/deliverables/{deliverableId}/archive" })
    .input(archiveDeliverableInput)
    .handler(async ({ input }) => {
      await runtime.deliverableStore.setArchived({
        deliverableId: input.deliverableId,
        archived: input.archived,
      });
      return { ok: true as const };
    });

  const deleteRevision = publicProcedure
    .route({
      method: "DELETE",
      path: "/deliverables/{deliverableId}/revisions/{revisionId}",
    })
    .input(deleteDeliverableRevisionInput)
    .handler(async ({ input }) => {
      await runtime.deliverableStore.deleteRevision(input);
      return { ok: true as const };
    });

  const remove = publicProcedure
    .route({ method: "DELETE", path: "/deliverables/{deliverableId}" })
    .input(deleteDeliverableInput)
    .handler(async ({ input }) => {
      await runtime.deliverableStore.deleteDeliverable(input.deliverableId);
      return { ok: true as const };
    });

  const prepareLocalOpen = publicProcedure
    .route({
      method: "POST",
      path: "/deliverables/{deliverableId}/revisions/{revisionId}/prepare-local-open",
    })
    .input(prepareLocalOpenDeliverableInput)
    .handler(
      async ({ input }) =>
        await runtime.deliverableStore.prepareLocalOpen({
          deliverableId: input.deliverableId,
          revisionId: input.revisionId,
        })
    );

  const restore = publicProcedure
    .route({ method: "POST", path: "/deliverables/{deliverableId}/restore" })
    .input(restoreDeliverableInput)
    .handler(
      async ({ input }) =>
        await runtime.deliverableStore.restoreRevision({
          deliverableId: input.deliverableId,
          revisionId: input.revisionId,
          ...(input.targetPath === undefined
            ? {}
            : { targetPath: input.targetPath }),
          resolveWorkspace: runtime.resolveSessionWorkspace,
        })
    );

  const createStaticHtmlPreviewTicket = publicProcedure
    .route({
      method: "POST",
      path: "/deliverables/static-html-preview-ticket",
    })
    .errors({
      BAD_REQUEST: ErrorMap.BAD_REQUEST,
      DELIVERABLE_NOT_FOUND: ErrorMap.DELIVERABLE_NOT_FOUND,
    })
    .input(createStaticHtmlPreviewTicketInput)
    .handler(async ({ input }) => {
      if (input.source === "deliverable") {
        const resolved = await runtime.deliverableStore.resolveRevisionFile({
          sessionId: input.sessionId,
          revisionId: input.revisionId,
          relativePath: input.entryPath,
        });
        if (!resolved) {
          throw new ApiError("DELIVERABLE_NOT_FOUND", {
            data: { deliverableId: input.revisionId },
          });
        }
        const minted = runtime.pluginRenderTickets.mint({
          sessionId: input.sessionId,
          canonicalId: "kernel:deliverable",
          viewId: "static-html",
          entry: `./${input.entryPath.replace(/^\/+/, "")}`,
          trust: "untrusted-content",
          approvedDomains: [],
          staticDeliverable: {
            kind: "deliverable",
            sessionId: input.sessionId,
            revisionId: input.revisionId,
            entryPath: input.entryPath,
          },
        });
        const useProxyWrapper = Boolean(runtime.env.AIFY_SANDBOX_ORIGIN);
        const sandboxOrigin = runtime.env.AIFY_SANDBOX_ORIGIN?.replace(
          /\/+$/u,
          ""
        );
        const base = `/api/plugin-sandbox/render/${encodeURIComponent(minted.ticket)}`;
        const pathUrl = useProxyWrapper ? `${base}?proxy=1` : base;
        return {
          ticket: minted.ticket,
          renderUrl: sandboxOrigin ? `${sandboxOrigin}${pathUrl}` : pathUrl,
          expiresAt: minted.expiresAt,
        };
      }

      const workspace = await runtime.resolveSessionWorkspace(input.sessionId);
      const resolvedFile = await resolveRegularFile(workspace, input.path);
      const entryDir = path.dirname(resolvedFile.realPath);
      const entryName = path.basename(resolvedFile.realPath);
      const minted = runtime.pluginRenderTickets.mint({
        sessionId: input.sessionId,
        canonicalId: "kernel:workspace",
        viewId: "static-html",
        entry: `./${entryName}`,
        rootPath: entryDir,
        trust: "untrusted-content",
        approvedDomains: [],
        staticDeliverable: {
          kind: "workspace",
          sessionId: input.sessionId,
          rootPath: entryDir,
          entryPath: entryName,
        },
      });
      const useProxyWrapper = Boolean(runtime.env.AIFY_SANDBOX_ORIGIN);
      const sandboxOrigin = runtime.env.AIFY_SANDBOX_ORIGIN?.replace(
        /\/+$/u,
        ""
      );
      const base = `/api/plugin-sandbox/render/${encodeURIComponent(minted.ticket)}`;
      const pathUrl = useProxyWrapper ? `${base}?proxy=1` : base;
      return {
        ticket: minted.ticket,
        renderUrl: sandboxOrigin ? `${sandboxOrigin}${pathUrl}` : pathUrl,
        expiresAt: minted.expiresAt,
      };
    });

  return {
    archive,
    createStaticHtmlPreviewTicket,
    delete: remove,
    deleteRevision,
    get,
    list,
    prepareLocalOpen,
    restore,
  };
}
