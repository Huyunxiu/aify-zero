import { ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";
import {
  linkLocalPluginInputSchema,
  pluginInstallIdInputSchema,
  setPluginEnabledInputSchema,
  uninstallPluginInputSchema,
} from "./plugin.schema";

/** Create Plugin ledger and `local-link` management procedures bound to one server runtime. */
export function createPluginRouter(runtime: ServerRuntime) {
  const { pluginService } = runtime;

  const list = publicProcedure
    .route({ method: "GET", path: "/plugins" })
    .handler(async () => ({
      items: await pluginService.list(),
    }));

  const get = publicProcedure
    .route({ method: "GET", path: "/plugins/{installId}" })
    .errors({ PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND })
    .input(pluginInstallIdInputSchema)
    .handler(async ({ input }) => await pluginService.get(input.installId));

  const linkLocal = publicProcedure
    .route({ method: "POST", path: "/plugins/local-link" })
    .errors({
      PLUGIN_DIRECTORY_NOT_FOUND: ErrorMap.PLUGIN_DIRECTORY_NOT_FOUND,
      PLUGIN_PATH_CONTAINMENT_VIOLATION:
        ErrorMap.PLUGIN_PATH_CONTAINMENT_VIOLATION,
      PLUGIN_MANIFEST_INVALID: ErrorMap.PLUGIN_MANIFEST_INVALID,
      PLUGIN_UNSUPPORTED_VERSION: ErrorMap.PLUGIN_UNSUPPORTED_VERSION,
      PLUGIN_NO_PHASE1_CAPABILITIES: ErrorMap.PLUGIN_NO_PHASE1_CAPABILITIES,
      PLUGIN_ALREADY_INSTALLED: ErrorMap.PLUGIN_ALREADY_INSTALLED,
    })
    .input(linkLocalPluginInputSchema)
    .handler(async ({ input }) => await pluginService.linkLocal(input));

  const reload = publicProcedure
    .route({ method: "POST", path: "/plugins/{installId}/reload" })
    .errors({ PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND })
    .input(pluginInstallIdInputSchema)
    .handler(async ({ input }) => await pluginService.reload(input.installId));

  const reloadAll = publicProcedure
    .route({ method: "POST", path: "/plugins/reload" })
    .handler(async () => ({
      items: await pluginService.reloadAll(),
    }));

  const setEnabled = publicProcedure
    .route({ method: "POST", path: "/plugins/{installId}/toggle" })
    .errors({ PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND })
    .input(setPluginEnabledInputSchema)
    .handler(
      async ({ input }) =>
        await pluginService.setEnabled(input.installId, input.enabled)
    );

  const uninstall = publicProcedure
    .route({ method: "DELETE", path: "/plugins/{installId}" })
    .errors({ PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND })
    .input(uninstallPluginInputSchema)
    .handler(
      async ({ input }) =>
        await pluginService.uninstall(
          input.installId,
          input.deleteData === undefined ? {} : { deleteData: input.deleteData }
        )
    );

  return {
    list,
    get,
    linkLocal,
    reload,
    reloadAll,
    setEnabled,
    uninstall,
  };
}
