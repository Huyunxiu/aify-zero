import { ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";
import {
  computerIdInputSchema,
  updateComputerInputSchema,
} from "./computer.schema";

/** Create Computer procedures bound to one server runtime. */
export function createComputerRouter(runtime: ServerRuntime) {
  const { computerService } = runtime;

  // GET /computers — list all Computers (Local Computer first)
  const list = publicProcedure
    .route({ method: "GET", path: "/computers" })
    .handler(async () => ({
      computers: await computerService.listComputers(),
    }));

  // GET /computers/{computerId} — read one Computer detail
  const get = publicProcedure
    .route({ method: "GET", path: "/computers/{computerId}" })
    .errors({ COMPUTER_NOT_FOUND: ErrorMap.COMPUTER_NOT_FOUND })
    .input(computerIdInputSchema)
    .handler(async ({ input }) => ({
      computer: await computerService.getComputer(input.computerId),
    }));

  // PUT /computers/{computerId} — update Computer name, default Isolation Tier, or env
  const update = publicProcedure
    .route({ method: "PUT", path: "/computers/{computerId}" })
    .errors({
      COMPUTER_NOT_FOUND: ErrorMap.COMPUTER_NOT_FOUND,
      ISOLATION_TIER_UNSUPPORTED: ErrorMap.ISOLATION_TIER_UNSUPPORTED,
    })
    .input(updateComputerInputSchema)
    .handler(async ({ input }) => ({
      computer: await computerService.updateComputer(input),
    }));

  // DELETE /computers/{computerId} — delete a Remote Computer (Local Computer is protected)
  const remove = publicProcedure
    .route({ method: "DELETE", path: "/computers/{computerId}" })
    .errors({
      COMPUTER_NOT_FOUND: ErrorMap.COMPUTER_NOT_FOUND,
      CANNOT_DELETE_LOCAL_COMPUTER: ErrorMap.CANNOT_DELETE_LOCAL_COMPUTER,
    })
    .input(computerIdInputSchema)
    .handler(
      async ({ input }) =>
        await computerService.deleteComputer(input.computerId)
    );

  return {
    list,
    get,
    update,
    delete: remove,
  };
}
