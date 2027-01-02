/**
 * Session-to-workspace resolution shared across workspace file routes,
 * terminal sessions, and review diff routes.
 *
 * Resolves the session's Computer (failing closed when offline) and returns
 * the active or acquired Sandbox so UI views never bypass the execution seam.
 */
import type { DataPaths } from "../../config";
import { ApiError } from "../../errors";
import type { NormalizedComputer } from "../../routers/computer/computer.service";
import type {
  AcquireSessionSandboxInput,
  SandboxRegistry,
} from "../../sandbox/registry";
import type { SessionDirectoryResolver } from "../../session/directories";
import type { SQLiteStore } from "../../storage/sqlite-store";
import type { WorkspaceRoots } from "./workspace.paths";

/**
 * Create a session-to-workspace resolver bound to an explicit store, directory
 * resolver, Computer service, Sandbox registry, and data paths.
 */
export function createWorkspaceService(deps: {
  readonly store: Pick<SQLiteStore, "getSessionById">;
  readonly resolveDirectories: SessionDirectoryResolver;
  readonly resolveComputerForRun: (
    computerId?: string
  ) => Promise<NormalizedComputer>;
  readonly sandboxes: Pick<SandboxRegistry, "acquire" | "getActive">;
  readonly paths: Pick<DataPaths, "getSessionDir">;
}) {
  return async (sessionId: string): Promise<WorkspaceRoots> => {
    const session = await deps.store.getSessionById(sessionId);
    if (session === null) {
      throw new ApiError("SESSION_NOT_FOUND", { data: { sessionId } });
    }

    const [resolved, computer] = await Promise.all([
      deps.resolveDirectories({
        botId: session.botId,
        projectId: session.projectId ?? undefined,
      }),
      deps.resolveComputerForRun(session.computerId),
    ]);

    const sessionDir = deps.paths.getSessionDir(sessionId);
    const acquireInput: AcquireSessionSandboxInput = {
      sessionId,
      computerId: computer.id,
      supportedIsolationTiers: computer.supportedIsolationTiers,
      computerDefaultIsolationTier: computer.defaultIsolationTier,
      projectDirs: resolved.projectDirs,
      sessionDir,
      sandbox: resolved.bot.sandbox,
      env: { ...computer.env, ...resolved.bot.env },
      ...(resolved.botIsolatedHomeDir === undefined
        ? {}
        : { homeDir: resolved.botIsolatedHomeDir }),
    };
    const activeSandbox = await deps.sandboxes.getActive(
      sessionId,
      acquireInput
    );
    const sandbox =
      activeSandbox ?? (await deps.sandboxes.acquire(acquireInput));

    return {
      primaryDir: resolved.primaryDir,
      roots: [...resolved.projectDirs, sessionDir],
      sandbox,
    };
  };
}

export type ResolveSessionWorkspace = ReturnType<typeof createWorkspaceService>;
