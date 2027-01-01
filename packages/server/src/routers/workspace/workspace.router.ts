/**
 * Workspace file routes: list directory entries, stat a file, and read paged UTF-8 text.
 */
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";
import {
  listEntries,
  locateWorkspacePath,
  readTextPage,
  statWorkspaceFile,
} from "./workspace.files";
import {
  listWorkspaceInput,
  locateWorkspaceInput,
  readWorkspaceInput,
  statWorkspaceInput,
} from "./workspace.schema";

/** Create workspace file procedures bound to one server runtime. */
export function createWorkspaceRouter(runtime: ServerRuntime) {
  // GET /workspace/entries — list direct children of a directory
  const list = publicProcedure
    .route({ method: "GET", path: "/workspace/entries" })
    .input(listWorkspaceInput)
    .handler(async ({ input }) => {
      const workspace = await runtime.resolveSessionWorkspace(input.sessionId);
      return await listEntries(workspace, input.path);
    });

  // GET /workspace/stat — path, version, and byte size of one file
  const stat = publicProcedure
    .route({ method: "GET", path: "/workspace/stat" })
    .input(statWorkspaceInput)
    .handler(async ({ input }) => {
      const workspace = await runtime.resolveSessionWorkspace(input.sessionId);
      return await statWorkspaceFile(workspace, input.path);
    });

  // GET /workspace/locate — real path and kind of a workspace file or directory
  const locate = publicProcedure
    .route({ method: "GET", path: "/workspace/locate" })
    .input(locateWorkspaceInput)
    .handler(async ({ input }) => {
      const workspace = await runtime.resolveSessionWorkspace(input.sessionId);
      return await locateWorkspacePath(workspace, input.path);
    });

  // GET /workspace/read — read UTF-8 text by line page
  const read = publicProcedure
    .route({ method: "GET", path: "/workspace/read" })
    .input(readWorkspaceInput)
    .handler(async ({ input, context }) => {
      const workspace = await runtime.resolveSessionWorkspace(input.sessionId);
      return await readTextPage(
        workspace,
        input.path,
        { offset: input.offset, limit: input.limit },
        { signal: context.signal }
      );
    });

  return { list, locate, read, stat };
}
