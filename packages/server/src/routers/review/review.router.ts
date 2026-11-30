/**
 * Review diff routes: list changes and read baseline/working text for one file.
 */
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";
import { reviewChangesInput, reviewFileInput } from "./review.schema";
import { readReviewChanges, readReviewFile } from "./review.service";

/** Create review diff procedures bound to one server runtime. */
export function createReviewRouter(runtime: ServerRuntime) {
  // GET /review/changes — changed paths relative to baseline in primaryDir
  const changes = publicProcedure
    .route({ method: "GET", path: "/review/changes" })
    .input(reviewChangesInput)
    .handler(async ({ input }) => {
      const workspace = await runtime.resolveSessionWorkspace(input.sessionId);
      return await readReviewChanges(workspace);
    });

  // GET /review/file — text on both sides of one change
  const file = publicProcedure
    .route({ method: "GET", path: "/review/file" })
    .input(reviewFileInput)
    .handler(async ({ input }) => {
      const workspace = await runtime.resolveSessionWorkspace(input.sessionId);
      return await readReviewFile(workspace, input.path);
    });

  return { changes, file };
}
