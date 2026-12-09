import { ApiError } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";
import { projectCreateSchema, projectUpdateSchema } from "./project.schema";

/** Create project procedures bound to one server runtime. */
export function createProjectRouter(runtime: ServerRuntime) {
  const { projectRepo } = runtime;

  // GET /projects — list all projects
  const list = publicProcedure
    .route({ method: "GET", path: "/projects" })
    .handler(async () => {
      const projects = await projectRepo.list();
      return { projects };
    });

  // POST /projects — create a project
  const create = publicProcedure
    .route({ method: "POST", path: "/projects" })
    .input(projectCreateSchema)
    .handler(async ({ input }) => {
      // Check primary directory uniqueness up front to report PROJECT_DIR_EXISTS cleanly.
      const existing = await projectRepo.findByPrimaryDir(input.primaryDir);
      if (existing) {
        throw new ApiError("PROJECT_DIR_EXISTS", {
          data: { primaryDir: input.primaryDir },
        });
      }

      return await projectRepo.create({
        name: input.name,
        primaryDir: input.primaryDir,
        additionalDirs: input.additionalDirs,
      });
    });

  // PUT /projects/{projectId} — update a project
  const update = publicProcedure
    .route({ method: "PUT", path: "/projects/{projectId}" })
    .input(projectUpdateSchema)
    .handler(async ({ input }) => {
      const { projectId, ...data } = input;

      const existing = await projectRepo.findById(projectId);
      if (!existing) {
        throw new ApiError("PROJECT_NOT_FOUND", { data: { projectId } });
      }

      // Check primary directory uniqueness against other projects on rename.
      const clash = await projectRepo.findByPrimaryDir(data.primaryDir);
      if (clash && clash.id !== projectId) {
        throw new ApiError("PROJECT_DIR_EXISTS", {
          data: { primaryDir: data.primaryDir },
        });
      }

      const { allowRules, ...rest } = data;
      return await projectRepo.update(projectId, {
        ...rest,
        ...(allowRules === undefined ? {} : { allowRules }),
      });
    });

  return {
    list,
    create,
    update,
  };
}
