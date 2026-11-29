import { homedir } from "node:os";

import { ApiError } from "../../errors";
import type { ProjectRepository } from "./project.repository";

/** Create a project directory service bound to an explicit project repository. */
export function createProjectService(projects: ProjectRepository) {
  /**
   * Project directories accessible to the agent, primary directory first.
   *
   * Falls back to the user home directory when no project is attached so tools
   * always have a writable working root.
   */
  const getProjectDirs = async (
    projectId?: string
  ): Promise<[string, ...string[]]> => {
    if (projectId) {
      const project = await projects.findById(projectId);
      // Do not silently fall back when an explicit projectId is missing.
      if (!project) {
        throw new ApiError("PROJECT_NOT_FOUND", { data: { projectId } });
      }
      return [project.primaryDir, ...project.additionalDirs];
    }

    return [homedir()];
  };

  const getPrimaryProjectDir = async (projectId?: string): Promise<string> => {
    const [primary] = await getProjectDirs(projectId);
    return primary;
  };

  return {
    getProjectDirs,
    getPrimaryProjectDir,
  };
}

export type ProjectService = ReturnType<typeof createProjectService>;
