import { ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";
import {
  computerIdInputSchema,
  createPairingCodeInputSchema,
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

  // POST /computers/pairing-codes — mint a 10-minute single-use Pairing Code
  const createPairingCode = publicProcedure
    .route({ method: "POST", path: "/computers/pairing-codes" })
    .input(createPairingCodeInputSchema)
    .handler(async ({ context, input }) => {
      const snapshot = await runtime.brainAccess.getSnapshot();
      const brainOrigin = await runtime.brainAccess.resolvePairingOrigin(
        context.origin,
        snapshot
      );
      return await computerService.createPairingCode({
        ...(input.name === undefined ? {} : { name: input.name }),
        brainOrigin,
        brainId: snapshot.brainId,
        brainPublicKey: snapshot.ed25519PublicKey,
        endpoints: snapshot.endpoints,
      });
    });

  // POST /computers/{computerId}/revoke-token — revoke a Remote Computer's token and drop its live socket
  const revokeToken = publicProcedure
    .route({ method: "POST", path: "/computers/{computerId}/revoke-token" })
    .errors({
      COMPUTER_NOT_FOUND: ErrorMap.COMPUTER_NOT_FOUND,
      BAD_REQUEST: ErrorMap.BAD_REQUEST,
    })
    .input(computerIdInputSchema)
    .handler(async ({ input }) => ({
      computer: await computerService.revokeComputerToken(input.computerId),
    }));

  // POST /computers/{computerId}/update-worker — trigger standalone Worker watchdog self-update
  const triggerUpdate = publicProcedure
    .route({ method: "POST", path: "/computers/{computerId}/update-worker" })
    .errors({
      COMPUTER_NOT_FOUND: ErrorMap.COMPUTER_NOT_FOUND,
      COMPUTER_UNAVAILABLE: ErrorMap.COMPUTER_UNAVAILABLE,
      BAD_REQUEST: ErrorMap.BAD_REQUEST,
    })
    .input(computerIdInputSchema)
    .handler(
      async ({ input }) =>
        await computerService.triggerWorkerUpdate(input.computerId)
    );

  // DELETE /computers/{computerId} — delete a Remote Computer (Local Computer is protected)
  const remove = publicProcedure
    .route({ method: "DELETE", path: "/computers/{computerId}" })
    .errors({
      COMPUTER_NOT_FOUND: ErrorMap.COMPUTER_NOT_FOUND,
      CANNOT_DELETE_LOCAL_COMPUTER: ErrorMap.CANNOT_DELETE_LOCAL_COMPUTER,
      COMPUTER_BUSY: ErrorMap.COMPUTER_BUSY,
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
    createPairingCode,
    revokeToken,
    triggerUpdate,
    delete: remove,
  };
}
