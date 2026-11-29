import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";

/** Create Runner read-only diagnostic procedures bound to one server runtime. */
export function createRunnerRouter(runtime: ServerRuntime) {
  /** Read-only state of the session Runner: active runs and paused sessions. */
  const getRunnerState = publicProcedure
    .route({ method: "GET", path: "/runner/state" })
    .handler(() => runtime.agentRunner.state());

  return { getRunnerState };
}
