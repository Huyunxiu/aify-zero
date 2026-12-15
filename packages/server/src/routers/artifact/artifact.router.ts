/**
 * Artifact workbench procedures: list, inspect, archive, delete, restore, and adopt.
 */
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";
import {
  adoptArtifactIntoSessionInput,
  archiveArtifactInput,
  deleteArtifactInput,
  deleteArtifactRevisionInput,
  getArtifactInput,
  listBotArtifactsInput,
  listSessionArtifactsInput,
  prepareLocalOpenArtifactInput,
  restoreArtifactInput,
} from "./artifact.schema";

/** Create Artifact oRPC procedures bound to one server runtime. */
export function createArtifactRouter(runtime: ServerRuntime) {
  const list = publicProcedure
    .route({ method: "GET", path: "/artifacts" })
    .input(listSessionArtifactsInput)
    .handler(async ({ input }) => ({
      artifacts: await runtime.artifactStore.listSessionArtifacts(
        input.sessionId,
        input.includeArchived === undefined
          ? undefined
          : { includeArchived: input.includeArchived }
      ),
    }));

  const listByBot = publicProcedure
    .route({ method: "GET", path: "/bots/{botId}/artifacts" })
    .input(listBotArtifactsInput)
    .handler(async ({ input }) => ({
      artifacts: await runtime.artifactStore.listByBot({
        botId: input.botId,
        ...(input.kind === undefined ? {} : { kind: input.kind }),
        ...(input.includeArchived === undefined
          ? {}
          : { includeArchived: input.includeArchived }),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
      }),
    }));

  const get = publicProcedure
    .route({ method: "GET", path: "/artifacts/{artifactId}" })
    .input(getArtifactInput)
    .handler(
      async ({ input }) =>
        await runtime.artifactStore.getDetail(input.artifactId)
    );

  const archive = publicProcedure
    .route({ method: "POST", path: "/artifacts/{artifactId}/archive" })
    .input(archiveArtifactInput)
    .handler(async ({ input }) => {
      await runtime.artifactStore.setArchived({
        artifactId: input.artifactId,
        archived: input.archived,
      });
      return { ok: true as const };
    });

  const deleteRevision = publicProcedure
    .route({
      method: "DELETE",
      path: "/artifacts/{artifactId}/revisions/{revisionId}",
    })
    .input(deleteArtifactRevisionInput)
    .handler(async ({ input }) => {
      await runtime.artifactStore.deleteRevision(input);
      return { ok: true as const };
    });

  const remove = publicProcedure
    .route({ method: "DELETE", path: "/artifacts/{artifactId}" })
    .input(deleteArtifactInput)
    .handler(async ({ input }) => {
      await runtime.artifactStore.deleteArtifact(input.artifactId);
      return { ok: true as const };
    });

  const prepareLocalOpen = publicProcedure
    .route({
      method: "POST",
      path: "/artifacts/{artifactId}/revisions/{revisionId}/prepare-local-open",
    })
    .input(prepareLocalOpenArtifactInput)
    .handler(
      async ({ input }) =>
        await runtime.artifactStore.prepareLocalOpen({
          artifactId: input.artifactId,
          revisionId: input.revisionId,
        })
    );

  const restore = publicProcedure
    .route({ method: "POST", path: "/artifacts/{artifactId}/restore" })
    .input(restoreArtifactInput)
    .handler(
      async ({ input }) =>
        await runtime.artifactStore.restoreRevision({
          artifactId: input.artifactId,
          revisionId: input.revisionId,
          ...(input.targetPath === undefined
            ? {}
            : { targetPath: input.targetPath }),
          resolveWorkspace: runtime.resolveSessionWorkspace,
        })
    );

  const adoptIntoSession = publicProcedure
    .route({ method: "POST", path: "/artifacts/{sourceArtifactId}/adopt" })
    .input(adoptArtifactIntoSessionInput)
    .handler(
      async ({ input }) =>
        await runtime.artifactStore.adoptIntoSession({
          sourceArtifactId: input.sourceArtifactId,
          ...(input.sourceRevisionId === undefined
            ? {}
            : { sourceRevisionId: input.sourceRevisionId }),
          ...(input.targetSessionId === undefined
            ? {}
            : { targetSessionId: input.targetSessionId }),
          ...(input.botId === undefined ? {} : { botId: input.botId }),
          ...(input.key === undefined ? {} : { key: input.key }),
          ...(input.title === undefined ? {} : { title: input.title }),
        })
    );

  return {
    adoptIntoSession,
    archive,
    delete: remove,
    deleteRevision,
    get,
    list,
    listByBot,
    prepareLocalOpen,
    restore,
  };
}
