import type { MemoryScope, MemoryScopeRef } from "@workspace/agent-client";

import { ApiError, ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import {
  MemoryDreamBusyError,
  MemoryFileExistsError,
  MemoryFileNotFoundError,
  MemoryModelNotFoundError,
  PinnedMemoryProtectedError,
} from "../../memory/adapter";
import type { ServerRuntime } from "../../runtime";
import {
  memoryDreamInputSchema,
  memoryExportInputSchema,
  memoryFileInputSchema,
  memoryMoveInputSchema,
  memoryRunsInputSchema,
  memoryScopeInputSchema,
  memoryWriteInputSchema,
} from "./memory.schema";

async function resolveScopeRef(
  runtime: Pick<ServerRuntime, "botRepo" | "projectRepo">,
  input: { scope: MemoryScope; scopeId?: string }
): Promise<MemoryScopeRef> {
  switch (input.scope) {
    case "operator": {
      return { scope: "operator", scopeId: "operator" };
    }
    case "bot": {
      const botId = input.scopeId ?? "";
      const bot = botId ? await runtime.botRepo.findById(botId) : null;
      if (!bot) {
        throw new ApiError("BOT_NOT_FOUND", { data: { botId } });
      }
      return { scope: "bot", scopeId: bot.id };
    }
    case "project": {
      const projectId = input.scopeId ?? "";
      const project = projectId
        ? await runtime.projectRepo.findById(projectId)
        : null;
      if (!project) {
        throw new ApiError("PROJECT_NOT_FOUND", { data: { projectId } });
      }
      return { scope: "project", scopeId: project.id };
    }
    default: {
      throw new ApiError("BAD_REQUEST");
    }
  }
}

function mapStoreError(error: unknown, path: string): never {
  if (error instanceof ApiError) {
    throw error;
  }
  if (error instanceof PinnedMemoryProtectedError) {
    throw new ApiError("MEMORY_PINNED_PROTECTED", {
      data: { scope: error.scope, path: error.path },
      cause: error,
    });
  }
  if (error instanceof MemoryFileExistsError) {
    throw new ApiError("MEMORY_FILE_EXISTS", {
      data: { path: error.path },
      cause: error,
    });
  }
  if (error instanceof MemoryFileNotFoundError) {
    throw new ApiError("MEMORY_FILE_NOT_FOUND", {
      data: { path },
      cause: error,
    });
  }
  if (error instanceof Error) {
    throw new ApiError("MEMORY_FILE_INVALID", {
      data: { path, reason: error.message },
      cause: error,
    });
  }
  throw error;
}

function mapDreamError(error: unknown): never {
  if (error instanceof MemoryDreamBusyError) {
    throw new ApiError("MEMORY_DREAM_BUSY", {
      data: { scope: error.scope, scopeId: error.scopeId },
      cause: error,
    });
  }
  if (error instanceof MemoryModelNotFoundError) {
    throw new ApiError("MODEL_NOT_FOUND", {
      data: { providerId: "", modelId: "" },
      cause: error,
    });
  }
  throw error;
}

/** Create three-scope Memory and Dreaming procedures bound to one runtime. */
export function createMemoryRouter(runtime: ServerRuntime) {
  const { memoryAdapter } = runtime;

  const state = publicProcedure
    .route({ method: "GET", path: "/memory/state" })
    .errors({
      BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND,
      PROJECT_NOT_FOUND: ErrorMap.PROJECT_NOT_FOUND,
    })
    .input(memoryScopeInputSchema)
    .handler(async ({ input }) => {
      const ref = await resolveScopeRef(runtime, input);
      return await memoryAdapter.getScopeState(ref);
    });

  const readFile = publicProcedure
    .route({ method: "GET", path: "/memory/file" })
    .errors({
      BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND,
      PROJECT_NOT_FOUND: ErrorMap.PROJECT_NOT_FOUND,
      MEMORY_FILE_NOT_FOUND: ErrorMap.MEMORY_FILE_NOT_FOUND,
      MEMORY_FILE_INVALID: ErrorMap.MEMORY_FILE_INVALID,
    })
    .input(memoryFileInputSchema)
    .handler(async ({ input }) => {
      const ref = await resolveScopeRef(runtime, input);
      try {
        return await memoryAdapter.readScopeFile(ref, input.path);
      } catch (error) {
        mapStoreError(error, input.path);
      }
    });

  const writeFile = publicProcedure
    .route({ method: "PUT", path: "/memory/file" })
    .errors({
      BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND,
      PROJECT_NOT_FOUND: ErrorMap.PROJECT_NOT_FOUND,
      MEMORY_PINNED_PROTECTED: ErrorMap.MEMORY_PINNED_PROTECTED,
      MEMORY_FILE_EXISTS: ErrorMap.MEMORY_FILE_EXISTS,
      MEMORY_FILE_INVALID: ErrorMap.MEMORY_FILE_INVALID,
    })
    .input(memoryWriteInputSchema)
    .handler(async ({ input }) => {
      const ref = await resolveScopeRef(runtime, input);
      try {
        return await memoryAdapter.writeScopeFile(
          ref,
          input.path,
          input.content,
          input.createOnly === true ? { createOnly: true } : undefined
        );
      } catch (error) {
        mapStoreError(error, input.path);
      }
    });

  const deleteFile = publicProcedure
    .route({ method: "DELETE", path: "/memory/file" })
    .errors({
      BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND,
      PROJECT_NOT_FOUND: ErrorMap.PROJECT_NOT_FOUND,
      MEMORY_FILE_NOT_FOUND: ErrorMap.MEMORY_FILE_NOT_FOUND,
      MEMORY_PINNED_PROTECTED: ErrorMap.MEMORY_PINNED_PROTECTED,
      MEMORY_FILE_INVALID: ErrorMap.MEMORY_FILE_INVALID,
    })
    .input(memoryFileInputSchema)
    .handler(async ({ input }) => {
      const ref = await resolveScopeRef(runtime, input);
      try {
        const result = await memoryAdapter.deleteScopeFile(ref, input.path);
        if (!result.removed) {
          throw new MemoryFileNotFoundError(input.path);
        }
        return result;
      } catch (error) {
        mapStoreError(error, input.path);
      }
    });

  const moveFile = publicProcedure
    .route({ method: "POST", path: "/memory/move" })
    .errors({
      BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND,
      PROJECT_NOT_FOUND: ErrorMap.PROJECT_NOT_FOUND,
      MEMORY_FILE_NOT_FOUND: ErrorMap.MEMORY_FILE_NOT_FOUND,
      MEMORY_FILE_EXISTS: ErrorMap.MEMORY_FILE_EXISTS,
      MEMORY_PINNED_PROTECTED: ErrorMap.MEMORY_PINNED_PROTECTED,
      MEMORY_FILE_INVALID: ErrorMap.MEMORY_FILE_INVALID,
    })
    .input(memoryMoveInputSchema)
    .handler(async ({ input }) => {
      const from = await resolveScopeRef(runtime, {
        scope: input.fromScope,
        ...(input.fromScopeId === undefined
          ? {}
          : { scopeId: input.fromScopeId }),
      });
      const to = await resolveScopeRef(runtime, {
        scope: input.toScope,
        ...(input.toScopeId === undefined ? {} : { scopeId: input.toScopeId }),
      });
      try {
        return await memoryAdapter.moveScopeFile({
          from,
          fromPath: input.fromPath,
          to,
          ...(input.toPath === undefined ? {} : { toPath: input.toPath }),
        });
      } catch (error) {
        mapStoreError(error, input.fromPath);
      }
    });

  const dream = publicProcedure
    .route({ method: "POST", path: "/memory/dream" })
    .errors({
      BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND,
      PROJECT_NOT_FOUND: ErrorMap.PROJECT_NOT_FOUND,
      MODEL_NOT_FOUND: ErrorMap.MODEL_NOT_FOUND,
      MEMORY_DREAM_BUSY: ErrorMap.MEMORY_DREAM_BUSY,
    })
    .input(memoryDreamInputSchema)
    .handler(async ({ input }) => {
      const ref =
        input.scope === undefined
          ? undefined
          : await resolveScopeRef(runtime, {
              scope: input.scope,
              ...(input.scopeId === undefined
                ? {}
                : { scopeId: input.scopeId }),
            });
      try {
        const run = await memoryAdapter.triggerDreaming({
          ...(ref === undefined
            ? {}
            : { scope: ref.scope, scopeId: ref.scopeId }),
          trigger: "manual",
        });
        return { run };
      } catch (error) {
        mapDreamError(error);
      }
    });

  const listRuns = publicProcedure
    .route({ method: "GET", path: "/memory/runs" })
    .errors({
      BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND,
      PROJECT_NOT_FOUND: ErrorMap.PROJECT_NOT_FOUND,
    })
    .input(memoryRunsInputSchema)
    .handler(async ({ input }) => {
      const ref =
        input.scope === undefined
          ? undefined
          : await resolveScopeRef(runtime, {
              scope: input.scope,
              ...(input.scopeId === undefined
                ? {}
                : { scopeId: input.scopeId }),
            });
      const runs = await memoryAdapter.listDreamingRuns({
        ...(ref === undefined
          ? {}
          : { scope: ref.scope, scopeId: ref.scopeId }),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
      });
      return { runs };
    });

  const exportMarkdown = publicProcedure
    .route({ method: "GET", path: "/memory/export" })
    .errors({
      BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND,
      PROJECT_NOT_FOUND: ErrorMap.PROJECT_NOT_FOUND,
    })
    .input(memoryExportInputSchema)
    .handler(async ({ input }) => {
      const ref =
        input.scope === undefined
          ? undefined
          : await resolveScopeRef(runtime, {
              scope: input.scope,
              ...(input.scopeId === undefined
                ? {}
                : { scopeId: input.scopeId }),
            });
      const markdown = await memoryAdapter.exportMarkdown(
        ref === undefined
          ? undefined
          : { scope: ref.scope, scopeId: ref.scopeId }
      );
      return { markdown };
    });

  return {
    state,
    readFile,
    writeFile,
    deleteFile,
    moveFile,
    dream,
    listRuns,
    exportMarkdown,
  };
}
