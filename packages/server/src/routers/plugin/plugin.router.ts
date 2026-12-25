import { ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";
import {
  installPluginInputSchema,
  linkLocalPluginInputSchema,
  pluginInstallIdInputSchema,
  previewInstallPluginInputSchema,
  setPluginEnabledInputSchema,
  uninstallPluginInputSchema,
} from "./plugin.schema";

const REGISTRY_INSTALL_ERRORS = {
  BAD_REQUEST: ErrorMap.BAD_REQUEST,
  REGISTRY_NOT_FOUND: ErrorMap.REGISTRY_NOT_FOUND,
  REGISTRY_ITEM_NOT_FOUND: ErrorMap.REGISTRY_ITEM_NOT_FOUND,
  REGISTRY_AUTH_INVALID: ErrorMap.REGISTRY_AUTH_INVALID,
  REGISTRY_UNAVAILABLE: ErrorMap.REGISTRY_UNAVAILABLE,
  PLUGIN_ALREADY_INSTALLED: ErrorMap.PLUGIN_ALREADY_INSTALLED,
  PLUGIN_PIN_INVALID: ErrorMap.PLUGIN_PIN_INVALID,
  PLUGIN_INTEGRITY_MISMATCH: ErrorMap.PLUGIN_INTEGRITY_MISMATCH,
  PLUGIN_DISTRIBUTION_UNSUPPORTED: ErrorMap.PLUGIN_DISTRIBUTION_UNSUPPORTED,
  PLUGIN_DEPENDENCY_CYCLE: ErrorMap.PLUGIN_DEPENDENCY_CYCLE,
  PLUGIN_DEPENDENCY_CONFLICT: ErrorMap.PLUGIN_DEPENDENCY_CONFLICT,
  PLUGIN_PATH_CONTAINMENT_VIOLATION: ErrorMap.PLUGIN_PATH_CONTAINMENT_VIOLATION,
  PLUGIN_MANIFEST_INVALID: ErrorMap.PLUGIN_MANIFEST_INVALID,
  PLUGIN_UNSUPPORTED_VERSION: ErrorMap.PLUGIN_UNSUPPORTED_VERSION,
  PLUGIN_NO_PHASE1_CAPABILITIES: ErrorMap.PLUGIN_NO_PHASE1_CAPABILITIES,
};

/** Create Plugin ledger, Registry install, and `local-link` procedures bound to one server runtime. */
export function createPluginRouter(runtime: ServerRuntime) {
  const { pluginService, pluginInstallManager } = runtime;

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

  const previewInstall = publicProcedure
    .route({ method: "POST", path: "/plugins/install/preview" })
    .errors(REGISTRY_INSTALL_ERRORS)
    .input(previewInstallPluginInputSchema)
    .handler(
      async ({ input }) => await pluginInstallManager.previewInstall(input)
    );

  const install = publicProcedure
    .route({ method: "POST", path: "/plugins/install" })
    .errors(REGISTRY_INSTALL_ERRORS)
    .input(installPluginInputSchema)
    .handler(async ({ input }) => await pluginInstallManager.install(input));

  const previewUninstall = publicProcedure
    .route({ method: "GET", path: "/plugins/{installId}/uninstall-preview" })
    .errors({ PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND })
    .input(pluginInstallIdInputSchema)
    .handler(
      async ({ input }) =>
        await pluginInstallManager.previewUninstall(input.installId)
    );

  const uninstall = publicProcedure
    .route({ method: "DELETE", path: "/plugins/{installId}" })
    .errors({
      PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND,
      PLUGIN_HAS_DEPENDENTS: ErrorMap.PLUGIN_HAS_DEPENDENTS,
    })
    .input(uninstallPluginInputSchema)
    .handler(async ({ input }) => {
      const result = await pluginInstallManager.uninstall(input);
      return {
        installId: result.installId,
        deleted: true,
        deletedIds: result.deletedIds,
        updatedDependentIds: result.updatedDependentIds,
      };
    });

  return {
    list,
    get,
    linkLocal,
    previewInstall,
    install,
    previewUninstall,
    reload,
    reloadAll,
    setEnabled,
    uninstall,
  };
}
