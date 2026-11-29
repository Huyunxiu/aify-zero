import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";

/** Create Outbox read-only diagnostic procedures bound to one server runtime. */
export function createOutboxRouter(runtime: ServerRuntime) {
  /** Read-only state of the Delivery Dispatcher. */
  const getOutboxState = publicProcedure
    .route({ method: "GET", path: "/outbox/state" })
    .handler(() => runtime.outboxDispatcher.state());

  return { getOutboxState };
}
