/**
 * Session-to-workspace root resolution shared across workspace file routes,
 * terminal sessions, and review diff routes.
 */
import type { DataPaths } from "../../config";
import { ApiError } from "../../errors";
import type { SessionDirectoryResolver } from "../../session/directories";
import type { SQLiteStore } from "../../storage/sqlite-store";
import type { WorkspaceRoots } from "./workspace.paths";

/**
 * Create a session-to-workspace resolver bound to an explicit store, directory resolver,
 * and data paths.
 */
export function createWorkspaceService(deps: {
  readonly store: Pick<SQLiteStore, "getSessionById">;
  readonly resolveDirectories: SessionDirectoryResolver;
  readonly paths: Pick<DataPaths, "getSessionDir">;
}) {
  return async (sessionId: string): Promise<WorkspaceRoots> => {
    const session = await deps.store.getSessionById(sessionId);
    if (session === null) {
      throw new ApiError("SESSION_NOT_FOUND", { data: { sessionId } });
    }

    const resolved = await deps.resolveDirectories({
      botId: session.botId,
      projectId: session.projectId ?? undefined,
    });

    return {
      primaryDir: resolved.primaryDir,
      roots: [...resolved.projectDirs, deps.paths.getSessionDir(sessionId)],
    };
  };
}

export type ResolveSessionWorkspace = ReturnType<typeof createWorkspaceService>;
