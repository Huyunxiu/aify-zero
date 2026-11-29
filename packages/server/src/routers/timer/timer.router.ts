import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";

/** Create Timer diagnostic procedures bound to one server runtime. */
export function createTimerRouter(runtime: ServerRuntime) {
  /** Read-only state of the timer scan loop and effective Time Zone. */
  const getTimerState = publicProcedure
    .route({ method: "GET", path: "/timer/state" })
    .handler(async () => ({
      ...(await runtime.timerScheduler.state()),
      timeZone: await runtime.settingsService.resolveTimeZone(),
    }));

  return { getTimerState };
}
