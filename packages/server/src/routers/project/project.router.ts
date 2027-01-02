import { ApiError, ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";
import {
  approveWorkspaceTrustInputSchema,
  projectCreateSchema,
  projectIdInputSchema,
  projectUpdateSchema,
} from "./project.schema";

const PROJECT_TRUST_ERRORS = {
  PROJECT_NOT_FOUND: ErrorMap.PROJECT_NOT_FOUND,
  PLUGIN_PATH_CONTAINMENT_VIOLATION: ErrorMap.PLUGIN_PATH_CONTAINMENT_VIOLATION,
  WORKSPACE_TRUST_MANIFEST_INVALID: ErrorMap.WORKSPACE_TRUST_MANIFEST_INVALID,
};

/** Create project procedures bound to one server runtime. */
export function createProjectRouter(runtime: ServerRuntime) {
  const { projectRepo, pluginConfigService, workspaceTrustService } = runtime;

  // GET /projects — list all projects
  const list = publicProcedure
    .route({ method: "GET", path: "/projects" })
    .handler(async () => {
      const projects = await projectRepo.list();
      return { projects };
    });

  const validateProjectDirs = async (
    computerId: string,
    primaryDir: string,
    additionalDirs: readonly string[]
  ): Promise<{ primaryDir: string; additionalDirs: string[] }> => {
    const validatedPrimary = await runtime.computerService.validateDir(
      computerId,
      primaryDir
    );
    const validatedAdditional = await Promise.all(
      additionalDirs.map((dir) =>
        runtime.computerService.validateDir(computerId, dir)
      )
    );
    const seen = new Set(validatedAdditional);
    if (
      seen.size !== validatedAdditional.length ||
      seen.has(validatedPrimary)
    ) {
      throw new ApiError("BAD_REQUEST", {
        message:
          "Additional directories must be unique and differ from the primary directory",
      });
    }
    return {
      primaryDir: validatedPrimary,
      additionalDirs: validatedAdditional,
    };
  };

  // POST /projects — create a project
  const create = publicProcedure
    .route({ method: "POST", path: "/projects" })
    .errors({
      BAD_REQUEST: ErrorMap.BAD_REQUEST,
      COMPUTER_NOT_FOUND: ErrorMap.COMPUTER_NOT_FOUND,
      PROJECT_DIR_EXISTS: ErrorMap.PROJECT_DIR_EXISTS,
      PROJECT_DIR_INVALID: ErrorMap.PROJECT_DIR_INVALID,
    })
    .input(projectCreateSchema)
    .handler(async ({ input }) => {
      const computer = await runtime.computerService.requireComputer(
        input.computerId
      );
      const { primaryDir, additionalDirs } = await validateProjectDirs(
        computer.id,
        input.primaryDir,
        input.additionalDirs
      );

      // Check (computerId, primaryDir) uniqueness up front to report PROJECT_DIR_EXISTS cleanly.
      const existing = await projectRepo.findByComputerAndPrimaryDir(
        computer.id,
        primaryDir
      );
      if (existing) {
        throw new ApiError("PROJECT_DIR_EXISTS", {
          data: { primaryDir },
        });
      }

      return await projectRepo.create({
        name: input.name,
        computerId: computer.id,
        primaryDir,
        additionalDirs,
      });
    });

  // PUT /projects/{projectId} — update a project
  const update = publicProcedure
    .route({ method: "PUT", path: "/projects/{projectId}" })
    .errors({
      BAD_REQUEST: ErrorMap.BAD_REQUEST,
      COMPUTER_NOT_FOUND: ErrorMap.COMPUTER_NOT_FOUND,
      PROJECT_NOT_FOUND: ErrorMap.PROJECT_NOT_FOUND,
      PROJECT_DIR_EXISTS: ErrorMap.PROJECT_DIR_EXISTS,
      PROJECT_DIR_INVALID: ErrorMap.PROJECT_DIR_INVALID,
    })
    .input(projectUpdateSchema)
    .handler(async ({ input }) => {
      const { projectId, ...data } = input;

      const existing = await projectRepo.findById(projectId);
      if (!existing) {
        throw new ApiError("PROJECT_NOT_FOUND", { data: { projectId } });
      }

      const targetComputerId = data.computerId ?? existing.computerId;
      await runtime.computerService.requireComputer(targetComputerId);
      const { primaryDir, additionalDirs } = await validateProjectDirs(
        targetComputerId,
        data.primaryDir,
        data.additionalDirs
      );

      // Check (computerId, primaryDir) uniqueness against other projects on rename or move.
      const clash = await projectRepo.findByComputerAndPrimaryDir(
        targetComputerId,
        primaryDir
      );
      if (clash && clash.id !== projectId) {
        throw new ApiError("PROJECT_DIR_EXISTS", {
          data: { primaryDir },
        });
      }

      const updated = await projectRepo.update(projectId, {
        ...data,
        primaryDir,
        additionalDirs,
        computerId: targetComputerId,
      });
      if (
        existing.computerId !== targetComputerId ||
        existing.primaryDir !== primaryDir
      ) {
        await workspaceTrustService.deleteForPrimaryDir(existing.primaryDir);
      }
      return updated;
    });

  // DELETE /projects/{projectId} — delete a project and cascade project-scoped config, secrets, and trust
  const remove = publicProcedure
    .route({ method: "DELETE", path: "/projects/{projectId}" })
    .errors({ PROJECT_NOT_FOUND: ErrorMap.PROJECT_NOT_FOUND })
    .input(projectIdInputSchema)
    .handler(async ({ input }) => {
      const deleted = await projectRepo.deleteById(input.projectId);
      if (!deleted) {
        throw new ApiError("PROJECT_NOT_FOUND", {
          data: { projectId: input.projectId },
        });
      }
      await Promise.all([
        pluginConfigService.deleteByScope({
          scope: "project",
          scopeId: deleted.id,
        }),
        workspaceTrustService.deleteForPrimaryDir(deleted.primaryDir),
        runtime.mcpHost.deleteScopeCredentials("project", deleted.id),
      ]);
      return { projectId: deleted.id, deleted: true };
    });

  // GET /projects/{projectId}/trust — inspect Workspace Trust status for primaryDir/.aify-zero/plugins.json
  const inspectTrust = publicProcedure
    .route({ method: "GET", path: "/projects/{projectId}/trust" })
    .errors(PROJECT_TRUST_ERRORS)
    .input(projectIdInputSchema)
    .handler(
      async ({ input }) =>
        await workspaceTrustService.inspectProject(input.projectId)
    );

  // POST /projects/{projectId}/trust/approve — approve current fingerprint and install missing external items
  const approveTrust = publicProcedure
    .route({ method: "POST", path: "/projects/{projectId}/trust/approve" })
    .errors(PROJECT_TRUST_ERRORS)
    .input(approveWorkspaceTrustInputSchema)
    .handler(
      async ({ input }) =>
        await workspaceTrustService.approveTrust(
          input.projectId,
          input.installMissingExternal === undefined
            ? {}
            : { installMissingExternal: input.installMissingExternal }
        )
    );

  // POST /projects/{projectId}/trust/safe-mode — force safe-mode (skip repo plugins and repo config overrides)
  const setSafeMode = publicProcedure
    .route({ method: "POST", path: "/projects/{projectId}/trust/safe-mode" })
    .errors(PROJECT_TRUST_ERRORS)
    .input(projectIdInputSchema)
    .handler(
      async ({ input }) =>
        await workspaceTrustService.setSafeMode(input.projectId)
    );

  // POST /projects/{projectId}/trust/revoke — revoke Workspace Trust back to untrusted
  const revokeTrust = publicProcedure
    .route({ method: "POST", path: "/projects/{projectId}/trust/revoke" })
    .errors(PROJECT_TRUST_ERRORS)
    .input(projectIdInputSchema)
    .handler(
      async ({ input }) =>
        await workspaceTrustService.revokeTrust(input.projectId)
    );

  return {
    list,
    create,
    update,
    delete: remove,
    inspectTrust,
    approveTrust,
    setSafeMode,
    revokeTrust,
  };
}
