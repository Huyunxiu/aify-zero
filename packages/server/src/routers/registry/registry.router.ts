import { ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";
import {
  createRegistrySourceInputSchema,
  discoverRegistryInputSchema,
  registrySourceIdInputSchema,
  resolveRegistryItemInputSchema,
  updateRegistrySourceInputSchema,
} from "./registry.schema";

/** Create multi-source Registry management, discovery, and resolution procedures. */
export function createRegistryRouter(runtime: ServerRuntime) {
  const { registryService } = runtime;

  const list = publicProcedure
    .route({ method: "GET", path: "/registries" })
    .handler(async () => ({
      items: await registryService.listSources(),
    }));

  const create = publicProcedure
    .route({ method: "POST", path: "/registries" })
    .errors({
      BAD_REQUEST: ErrorMap.BAD_REQUEST,
      REGISTRY_ALREADY_EXISTS: ErrorMap.REGISTRY_ALREADY_EXISTS,
      REGISTRY_PRESET_READONLY: ErrorMap.REGISTRY_PRESET_READONLY,
      REGISTRY_AUTH_INVALID: ErrorMap.REGISTRY_AUTH_INVALID,
    })
    .input(createRegistrySourceInputSchema)
    .handler(async ({ input }) => await registryService.createSource(input));

  const update = publicProcedure
    .route({ method: "PATCH", path: "/registries/{sourceId}" })
    .errors({
      BAD_REQUEST: ErrorMap.BAD_REQUEST,
      REGISTRY_NOT_FOUND: ErrorMap.REGISTRY_NOT_FOUND,
      REGISTRY_PRESET_READONLY: ErrorMap.REGISTRY_PRESET_READONLY,
      REGISTRY_AUTH_INVALID: ErrorMap.REGISTRY_AUTH_INVALID,
    })
    .input(updateRegistrySourceInputSchema)
    .handler(async ({ input }) => {
      const { sourceId, ...patch } = input;
      return await registryService.updateSource(sourceId, patch);
    });

  const remove = publicProcedure
    .route({ method: "DELETE", path: "/registries/{sourceId}" })
    .errors({
      REGISTRY_NOT_FOUND: ErrorMap.REGISTRY_NOT_FOUND,
      REGISTRY_PRESET_READONLY: ErrorMap.REGISTRY_PRESET_READONLY,
    })
    .input(registrySourceIdInputSchema)
    .handler(
      async ({ input }) => await registryService.deleteSource(input.sourceId)
    );

  const discover = publicProcedure
    .route({ method: "POST", path: "/registries/discover" })
    .errors({
      REGISTRY_NOT_FOUND: ErrorMap.REGISTRY_NOT_FOUND,
      REGISTRY_AUTH_INVALID: ErrorMap.REGISTRY_AUTH_INVALID,
      REGISTRY_UNAVAILABLE: ErrorMap.REGISTRY_UNAVAILABLE,
    })
    .input(discoverRegistryInputSchema)
    .handler(async ({ input }) => ({
      pages: await registryService.discover(input),
    }));

  const resolve = publicProcedure
    .route({ method: "POST", path: "/registries/resolve" })
    .errors({
      REGISTRY_NOT_FOUND: ErrorMap.REGISTRY_NOT_FOUND,
      REGISTRY_ITEM_NOT_FOUND: ErrorMap.REGISTRY_ITEM_NOT_FOUND,
      REGISTRY_AUTH_INVALID: ErrorMap.REGISTRY_AUTH_INVALID,
      REGISTRY_UNAVAILABLE: ErrorMap.REGISTRY_UNAVAILABLE,
      PLUGIN_PIN_INVALID: ErrorMap.PLUGIN_PIN_INVALID,
      PLUGIN_DISTRIBUTION_UNSUPPORTED: ErrorMap.PLUGIN_DISTRIBUTION_UNSUPPORTED,
      PLUGIN_NO_PHASE1_CAPABILITIES: ErrorMap.PLUGIN_NO_PHASE1_CAPABILITIES,
    })
    .input(resolveRegistryItemInputSchema)
    .handler(async ({ input }) => {
      const resolved = await registryService.resolve(input.item, input.pin);
      return {
        canonicalId: resolved.canonicalId,
        name: resolved.name,
        ...(resolved.displayName === undefined
          ? {}
          : { displayName: resolved.displayName }),
        ...(resolved.description === undefined
          ? {}
          : { description: resolved.description }),
        kind: resolved.kind,
        format: resolved.format,
        source: resolved.source,
        pin: resolved.pin,
        registryDependencies: resolved.registryDependencies,
        ...(resolved.distributions === undefined
          ? {}
          : { distributions: resolved.distributions }),
        ...(resolved.selectedDistribution === undefined
          ? {}
          : { selectedDistribution: resolved.selectedDistribution }),
        ...(resolved.configSchema === undefined
          ? {}
          : { configSchema: resolved.configSchema }),
      };
    });

  return {
    list,
    create,
    update,
    delete: remove,
    discover,
    resolve,
  };
}
