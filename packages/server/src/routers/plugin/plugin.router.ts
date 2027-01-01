import { ApiError, ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import {
  isBuiltInPluginInstallId,
  listBuiltInServerConfigSpecs,
  parseBuiltInPluginInstallId,
} from "../../plugin/builtin-plugins";
import {
  reconcileScopedPluginTransports,
  snapshotScopedPluginTransports,
} from "../../plugin/mcp-runtime";
import type { ServerRuntime } from "../../runtime";
import { createPluginCanvasRouter } from "./canvas.router";
import {
  confirmUrlSecretInheritanceInputSchema,
  contextDiagnosticsInputSchema,
  deletePluginConfigInputSchema,
  deletePluginSecretInputSchema,
  getPluginConfigInputSchema,
  installPluginInputSchema,
  linkLocalPluginInputSchema,
  pluginInstallIdInputSchema,
  previewInstallPluginInputSchema,
  resolveEffectiveScopeId,
  rollbackPluginInputSchema,
  setPluginAllHooksMutedInputSchema,
  setPluginComponentEnabledInputSchema,
  setPluginConfigInputSchema,
  setPluginEnabledInputSchema,
  setPluginRuntimeNameInputSchema,
  setPluginSecretInputSchema,
  uninstallPluginInputSchema,
  upgradePluginInputSchema,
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

const UPGRADE_ERRORS = {
  ...REGISTRY_INSTALL_ERRORS,
  PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND,
  PLUGIN_UPGRADE_UNSUPPORTED: ErrorMap.PLUGIN_UPGRADE_UNSUPPORTED,
  PLUGIN_PROJECT_RANGE_CONFLICT: ErrorMap.PLUGIN_PROJECT_RANGE_CONFLICT,
};

/** Create Plugin ledger, Registry install, and `local-link` procedures bound to one server runtime. */
export function createPluginRouter(runtime: ServerRuntime) {
  const {
    pluginService,
    pluginInstallManager,
    pluginConfigService,
    pluginDiagnosticsService,
    workspaceTrustService,
  } = runtime;

  const resolveBuiltInPlugin = (installId: string) => {
    const canonicalId = parseBuiltInPluginInstallId(installId);
    if (canonicalId === undefined) {
      return;
    }
    const definition = runtime.builtInPlugins.get(canonicalId);
    if (definition === undefined) {
      throw new ApiError("PLUGIN_NOT_FOUND", {
        data: { installId },
      });
    }
    return definition;
  };

  const buildBuiltInOverview = (
    def: ReturnType<typeof runtime.builtInPlugins.list>[number]
  ) => {
    const record = runtime.builtInPlugins.toInstallRecord(def);
    const disabled = new Set(record.disabledComponents);
    const skills = (def.skills ?? []).map((skill) => ({
      name: skill.name,
      componentKey: `skill:${skill.name}`,
      disabled: disabled.has(`skill:${skill.name}`),
      description: skill.description,
      location: skill.location,
    }));
    const mcpServers = Object.entries(def.inProcessServers ?? {}).map(
      ([serverKey, srv]) => ({
        serverId: `builtin:${def.canonicalId}:${serverKey}`,
        serverKey,
        componentKey: `mcp:${serverKey}`,
        disabled: disabled.has(`mcp:${serverKey}`),
        runtimeName: def.manifest.name,
        exposure: srv.exposure ?? "direct",
        ...(srv.exposure === "direct"
          ? { recommendedExposure: "direct" as const }
          : {}),
        transportType: "stdio" as const,
      })
    );
    return {
      record,
      dataDir: def.dataDir,
      manifest: def.manifest,
      skills,
      mcpServers,
      hooks: [],
      hookCount: 0,
      warnings: [],
      componentDiagnostics: [],
    };
  };

  const list = publicProcedure
    .route({ method: "GET", path: "/plugins" })
    .handler(async () => {
      const installed = await pluginService.list();
      const builtIns = runtime.builtInPlugins
        .list()
        .map((def) => buildBuiltInOverview(def));
      return {
        items: [...builtIns, ...installed],
      };
    });

  const get = publicProcedure
    .route({ method: "GET", path: "/plugins/{installId}" })
    .errors({ PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND })
    .input(pluginInstallIdInputSchema)
    .handler(async ({ input }) => {
      const builtIn = resolveBuiltInPlugin(input.installId);
      if (builtIn !== undefined) {
        return buildBuiltInOverview(builtIn);
      }
      return await pluginService.get(input.installId);
    });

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
    .errors({
      BAD_REQUEST: ErrorMap.BAD_REQUEST,
      PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND,
    })
    .input(pluginInstallIdInputSchema)
    .handler(async ({ input }) => {
      if (isBuiltInPluginInstallId(input.installId)) {
        throw new ApiError("BAD_REQUEST", {
          message: "Built-in Plugins do not support manual reload.",
        });
      }
      return await pluginService.reload(input.installId);
    });

  const reloadAll = publicProcedure
    .route({ method: "POST", path: "/plugins/reload" })
    .handler(async () => ({
      items: await pluginService.reloadAll(),
    }));

  const setEnabled = publicProcedure
    .route({ method: "POST", path: "/plugins/{installId}/toggle" })
    .errors({ PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND })
    .input(setPluginEnabledInputSchema)
    .handler(async ({ input }) => {
      const builtIn = resolveBuiltInPlugin(input.installId);
      if (builtIn !== undefined) {
        const previous = runtime.builtInPlugins.getState(builtIn.canonicalId);
        await runtime.builtInPluginStateRepo.upsert({
          canonicalId: builtIn.canonicalId,
          enabled: input.enabled,
          disabledComponents: previous.disabledComponents,
        });
        runtime.builtInPlugins.setEnabled(builtIn.canonicalId, input.enabled);
        if (!input.enabled) {
          await runtime.retireBuiltInMcpServers(builtIn.canonicalId);
        }
        return buildBuiltInOverview(builtIn);
      }
      return await pluginService.setEnabled(input.installId, input.enabled);
    });

  const setRuntimeName = publicProcedure
    .route({ method: "POST", path: "/plugins/{installId}/runtime-name" })
    .errors({
      BAD_REQUEST: ErrorMap.BAD_REQUEST,
      PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND,
    })
    .input(setPluginRuntimeNameInputSchema)
    .handler(
      async ({ input }) =>
        await pluginService.setMcpRuntimeName(
          input.installId,
          input.runtimeName
        )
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
    .errors({
      BAD_REQUEST: ErrorMap.BAD_REQUEST,
      PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND,
    })
    .input(pluginInstallIdInputSchema)
    .handler(async ({ input }) => {
      if (isBuiltInPluginInstallId(input.installId)) {
        throw new ApiError("BAD_REQUEST", {
          message: "Built-in Plugins cannot be uninstalled.",
        });
      }
      return await pluginInstallManager.previewUninstall(input.installId);
    });

  const uninstall = publicProcedure
    .route({ method: "DELETE", path: "/plugins/{installId}" })
    .errors({
      BAD_REQUEST: ErrorMap.BAD_REQUEST,
      PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND,
      PLUGIN_HAS_DEPENDENTS: ErrorMap.PLUGIN_HAS_DEPENDENTS,
    })
    .input(uninstallPluginInputSchema)
    .handler(async ({ input }) => {
      if (isBuiltInPluginInstallId(input.installId)) {
        throw new ApiError("BAD_REQUEST", {
          message:
            "Built-in Plugins cannot be uninstalled. Disable them instead.",
        });
      }
      const result = await pluginInstallManager.uninstall(input);
      return {
        installId: result.installId,
        deleted: true,
        deletedIds: result.deletedIds,
        updatedDependentIds: result.updatedDependentIds,
      };
    });

  const resolveConfigTarget = async (input: {
    readonly installId?: string;
    readonly canonicalId?: string;
    readonly scope: "operator" | "bot" | "project";
    readonly scopeId?: string;
    readonly projectId?: string;
  }) => {
    const scopeId = resolveEffectiveScopeId(input);
    const effectiveProjectId =
      input.projectId ?? (input.scope === "project" ? scopeId : undefined);

    if (input.installId !== undefined) {
      const builtIn = resolveBuiltInPlugin(input.installId);
      if (builtIn !== undefined) {
        const record = runtime.builtInPlugins.toInstallRecord(builtIn);
        const disabled = new Set(record.disabledComponents);
        return {
          scopeId,
          effectiveProjectId,
          installId: input.installId,
          kind: record.kind,
          isRepoLocal: false,
          isBuiltIn: true,
          canonicalId: record.canonicalId,
          rootPath: builtIn.rootPath,
          schema: builtIn.manifest.config,
          mcpServers: undefined,
          builtInServers: listBuiltInServerConfigSpecs(builtIn, disabled),
          hooks: undefined,
        };
      }
      const overview = await pluginService.get(input.installId);
      const snapshot = pluginService.getLoadedSnapshot(input.installId);
      return {
        scopeId,
        effectiveProjectId,
        installId: input.installId,
        kind: overview.record.kind,
        isRepoLocal: false,
        isBuiltIn: false,
        canonicalId: overview.record.canonicalId,
        rootPath: snapshot?.rootPath,
        schema: snapshot?.manifest.config,
        mcpServers: snapshot?.mcpServers,
        builtInServers: undefined,
        hooks: snapshot?.hooks,
      };
    }

    const canonicalId = input.canonicalId!;
    const localPlugin =
      effectiveProjectId === undefined
        ? null
        : await workspaceTrustService.findRepoLocalPlugin(
            effectiveProjectId,
            canonicalId
          );
    if (!localPlugin) {
      throw new ApiError("PLUGIN_NOT_FOUND", {
        data: { installId: canonicalId },
      });
    }
    return {
      scopeId,
      effectiveProjectId,
      installId: undefined,
      kind: "plugin" as const,
      isRepoLocal: true,
      isBuiltIn: false,
      canonicalId: localPlugin.canonicalId,
      rootPath: localPlugin.rootPath,
      schema: localPlugin.manifest.config,
      mcpServers: localPlugin.mcpServers,
      builtInServers: undefined,
      hooks: localPlugin.hooks,
    };
  };

  const getConfig = publicProcedure
    .route({ method: "GET", path: "/plugins/config" })
    .errors({
      PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND,
      PROJECT_NOT_FOUND: ErrorMap.PROJECT_NOT_FOUND,
    })
    .input(getPluginConfigInputSchema)
    .handler(async ({ input }) => {
      const target = await resolveConfigTarget(input);
      const repoConfigMap =
        target.effectiveProjectId === undefined
          ? undefined
          : await workspaceTrustService.getTrustedRepoConfig(
              target.effectiveProjectId
            );
      const repoConfig = repoConfigMap?.get(target.canonicalId);
      return await pluginConfigService.getScopedConfigView({
        canonicalId: target.canonicalId,
        schema: target.schema ?? {},
        scope: input.scope,
        scopeId: target.scopeId,
        ...(input.botId === undefined ? {} : { botId: input.botId }),
        ...(target.effectiveProjectId === undefined
          ? {}
          : { projectId: target.effectiveProjectId }),
        ...(repoConfig === undefined ? {} : { repoConfig }),
        ...(target.mcpServers === undefined
          ? {}
          : { mcpServers: target.mcpServers }),
        ...(target.builtInServers === undefined
          ? {}
          : { builtInServers: target.builtInServers }),
        ...(target.hooks === undefined ? {} : { hooks: target.hooks }),
        ...(target.rootPath === undefined
          ? {}
          : { pluginRoot: target.rootPath }),
      });
    });

  const setConfig = publicProcedure
    .route({ method: "POST", path: "/plugins/config" })
    .errors({
      PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND,
      PLUGIN_CONFIG_INVALID: ErrorMap.PLUGIN_CONFIG_INVALID,
    })
    .input(setPluginConfigInputSchema)
    .handler(async ({ input }) => {
      const target = await resolveConfigTarget(input);
      const beforeTransports = await snapshotScopedPluginTransports({
        target,
        scope: input.scope,
        pluginConfigService,
        workspaceTrustService,
      });
      const value = await pluginConfigService.setConfigValue({
        scope: input.scope,
        scopeId: target.scopeId,
        canonicalId: target.canonicalId,
        key: input.key,
        value: input.value,
        ...(target.schema === undefined ? {} : { schema: target.schema }),
      });
      await reconcileScopedPluginTransports({
        target,
        scope: input.scope,
        before: beforeTransports,
        pluginConfigService,
        workspaceTrustService,
        mcpHost: runtime.mcpHost,
        reconcileOperatorMcp: () => pluginService.reconcileMcp(),
      });
      if (target.isBuiltIn) {
        await runtime.retireBuiltInMcpServers(target.canonicalId);
      }
      return { key: input.key, value };
    });

  const deleteConfig = publicProcedure
    .route({ method: "DELETE", path: "/plugins/config" })
    .errors({ PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND })
    .input(deletePluginConfigInputSchema)
    .handler(async ({ input }) => {
      const target = await resolveConfigTarget(input);
      const beforeTransports = await snapshotScopedPluginTransports({
        target,
        scope: input.scope,
        pluginConfigService,
        workspaceTrustService,
      });
      const deleted = await pluginConfigService.deleteConfigValue({
        scope: input.scope,
        scopeId: target.scopeId,
        canonicalId: target.canonicalId,
        key: input.key,
      });
      await reconcileScopedPluginTransports({
        target,
        scope: input.scope,
        before: beforeTransports,
        pluginConfigService,
        workspaceTrustService,
        mcpHost: runtime.mcpHost,
        reconcileOperatorMcp: () => pluginService.reconcileMcp(),
      });
      if (target.isBuiltIn) {
        await runtime.retireBuiltInMcpServers(target.canonicalId);
      }
      return { key: input.key, deleted };
    });

  const setSecret = publicProcedure
    .route({ method: "POST", path: "/plugins/secrets" })
    .errors({
      PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND,
      PLUGIN_SECRET_INVALID: ErrorMap.PLUGIN_SECRET_INVALID,
      PLUGIN_SECRET_MASTER_KEY_INVALID:
        ErrorMap.PLUGIN_SECRET_MASTER_KEY_INVALID,
    })
    .input(setPluginSecretInputSchema)
    .handler(async ({ input }) => {
      const target = await resolveConfigTarget(input);
      const status =
        input.mode === "encrypted"
          ? await pluginConfigService.setSecretValue({
              scope: input.scope,
              scopeId: target.scopeId,
              canonicalId: target.canonicalId,
              key: input.key,
              value: input.value,
              ...(target.schema === undefined ? {} : { schema: target.schema }),
            })
          : await pluginConfigService.bindSecretEnv({
              scope: input.scope,
              scopeId: target.scopeId,
              canonicalId: target.canonicalId,
              key: input.key,
              envVarName: input.envVarName,
              ...(target.schema === undefined ? {} : { schema: target.schema }),
            });
      await pluginService.reconcileMcp();
      if (target.isBuiltIn) {
        await runtime.retireBuiltInMcpServers(target.canonicalId);
      }
      return status;
    });

  const deleteSecret = publicProcedure
    .route({ method: "DELETE", path: "/plugins/secrets" })
    .errors({ PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND })
    .input(deletePluginSecretInputSchema)
    .handler(async ({ input }) => {
      const target = await resolveConfigTarget(input);
      const deleted = await pluginConfigService.deleteSecret({
        scope: input.scope,
        scopeId: target.scopeId,
        canonicalId: target.canonicalId,
        key: input.key,
      });
      await pluginService.reconcileMcp();
      if (target.isBuiltIn) {
        await runtime.retireBuiltInMcpServers(target.canonicalId);
      }
      return { key: input.key, deleted };
    });

  const confirmUrlSecretInheritance = publicProcedure
    .route({
      method: "POST",
      path: "/plugins/confirm-url-secret-inheritance",
    })
    .errors({
      PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND,
      PLUGIN_CONFIG_INVALID: ErrorMap.PLUGIN_CONFIG_INVALID,
    })
    .input(confirmUrlSecretInheritanceInputSchema)
    .handler(async ({ input }) => {
      const target = await resolveConfigTarget(input);
      await pluginConfigService.confirmUrlSecretInheritance({
        scope: input.scope,
        scopeId: target.scopeId,
        canonicalId: target.canonicalId,
        urlFingerprint: input.urlFingerprint,
      });
      await pluginService.reconcileMcp();
      if (target.isBuiltIn) {
        await runtime.retireBuiltInMcpServers(target.canonicalId);
      }
      return { confirmed: true };
    });

  const previewUpgrade = publicProcedure
    .route({ method: "POST", path: "/plugins/{installId}/upgrade/preview" })
    .errors(UPGRADE_ERRORS)
    .input(upgradePluginInputSchema)
    .handler(async ({ input }) => {
      if (isBuiltInPluginInstallId(input.installId)) {
        throw new ApiError("PLUGIN_UPGRADE_UNSUPPORTED", {
          message:
            "Built-in Plugins update with Aify Zero and cannot be upgraded separately.",
        });
      }
      return await pluginInstallManager.previewUpgrade(input);
    });

  const upgrade = publicProcedure
    .route({ method: "POST", path: "/plugins/{installId}/upgrade" })
    .errors(UPGRADE_ERRORS)
    .input(upgradePluginInputSchema)
    .handler(async ({ input }) => {
      if (isBuiltInPluginInstallId(input.installId)) {
        throw new ApiError("PLUGIN_UPGRADE_UNSUPPORTED", {
          message:
            "Built-in Plugins update with Aify Zero and cannot be upgraded separately.",
        });
      }
      return await pluginInstallManager.upgrade(input);
    });

  const previewRollback = publicProcedure
    .route({ method: "GET", path: "/plugins/{installId}/rollback/preview" })
    .errors({
      PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND,
      PLUGIN_UPGRADE_UNSUPPORTED: ErrorMap.PLUGIN_UPGRADE_UNSUPPORTED,
    })
    .input(pluginInstallIdInputSchema)
    .handler(async ({ input }) => {
      if (isBuiltInPluginInstallId(input.installId)) {
        throw new ApiError("PLUGIN_UPGRADE_UNSUPPORTED", {
          message: "Built-in Plugins do not support rollback.",
        });
      }
      return await pluginInstallManager.previewRollback(input.installId);
    });

  const rollback = publicProcedure
    .route({ method: "POST", path: "/plugins/{installId}/rollback" })
    .errors({
      PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND,
      PLUGIN_UPGRADE_UNSUPPORTED: ErrorMap.PLUGIN_UPGRADE_UNSUPPORTED,
      PLUGIN_ROLLBACK_UNAVAILABLE: ErrorMap.PLUGIN_ROLLBACK_UNAVAILABLE,
      PLUGIN_ROLLBACK_BLOCKED: ErrorMap.PLUGIN_ROLLBACK_BLOCKED,
    })
    .input(rollbackPluginInputSchema)
    .handler(async ({ input }) => {
      if (isBuiltInPluginInstallId(input.installId)) {
        throw new ApiError("PLUGIN_UPGRADE_UNSUPPORTED", {
          message: "Built-in Plugins do not support rollback.",
        });
      }
      return await pluginInstallManager.rollback(input);
    });

  const repairFromPin = publicProcedure
    .route({ method: "POST", path: "/plugins/{installId}/repair" })
    .errors(UPGRADE_ERRORS)
    .input(pluginInstallIdInputSchema)
    .handler(
      async ({ input }) =>
        await pluginInstallManager.repairFromPin(input.installId)
    );

  const verifyIntegrity = publicProcedure
    .route({ method: "POST", path: "/plugins/{installId}/verify-integrity" })
    .errors({ PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND })
    .input(pluginInstallIdInputSchema)
    .handler(
      async ({ input }) => await pluginService.verifyIntegrity(input.installId)
    );

  const setComponentEnabled = publicProcedure
    .route({ method: "POST", path: "/plugins/{installId}/components/toggle" })
    .errors({
      PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND,
      PLUGIN_GUARD_HOOK_CONFIRM_REQUIRED:
        ErrorMap.PLUGIN_GUARD_HOOK_CONFIRM_REQUIRED,
    })
    .input(setPluginComponentEnabledInputSchema)
    .handler(async ({ input }) => {
      const builtIn = resolveBuiltInPlugin(input.installId);
      if (builtIn !== undefined) {
        const current = runtime.builtInPlugins.getState(builtIn.canonicalId);
        const nextDisabled = new Set(current.disabledComponents);
        if (input.enabled) {
          nextDisabled.delete(input.componentKey);
        } else {
          nextDisabled.add(input.componentKey);
        }
        await runtime.builtInPluginStateRepo.upsert({
          canonicalId: builtIn.canonicalId,
          enabled: current.enabled,
          disabledComponents: [...nextDisabled],
        });
        runtime.builtInPlugins.setComponentDisabled(
          builtIn.canonicalId,
          input.componentKey,
          !input.enabled
        );
        if (!input.enabled && input.componentKey.startsWith("mcp:")) {
          await runtime.retireBuiltInMcpServers(builtIn.canonicalId);
        }
        return buildBuiltInOverview(builtIn);
      }
      return await pluginService.setComponentEnabled(
        input.installId,
        input.componentKey,
        input.enabled,
        ...(input.confirmGuardHook === undefined
          ? []
          : [{ confirmGuardHook: input.confirmGuardHook }])
      );
    });

  const setAllHooksMuted = publicProcedure
    .route({ method: "POST", path: "/plugins/{installId}/hooks/mute-all" })
    .errors({
      PLUGIN_NOT_FOUND: ErrorMap.PLUGIN_NOT_FOUND,
      PLUGIN_GUARD_HOOK_CONFIRM_REQUIRED:
        ErrorMap.PLUGIN_GUARD_HOOK_CONFIRM_REQUIRED,
    })
    .input(setPluginAllHooksMutedInputSchema)
    .handler(
      async ({ input }) =>
        await pluginService.setAllHooksMuted(
          input.installId,
          input.muted,
          ...(input.confirmGuardHook === undefined
            ? []
            : [{ confirmGuardHook: input.confirmGuardHook }])
        )
    );

  const diagnosticsGlobal = publicProcedure
    .route({ method: "GET", path: "/plugins/diagnostics/global" })
    .handler(async () => await pluginDiagnosticsService.getGlobalDiagnostics());

  const diagnosticsContext = publicProcedure
    .route({ method: "GET", path: "/plugins/diagnostics/context" })
    .errors({
      SESSION_NOT_FOUND: ErrorMap.SESSION_NOT_FOUND,
      PROJECT_NOT_FOUND: ErrorMap.PROJECT_NOT_FOUND,
      BOT_NOT_FOUND: ErrorMap.BOT_NOT_FOUND,
    })
    .input(contextDiagnosticsInputSchema)
    .handler(
      async ({ input }) =>
        await pluginDiagnosticsService.getContextDiagnostics(input)
    );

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
    setRuntimeName,
    setComponentEnabled,
    setAllHooksMuted,
    uninstall,
    previewUpgrade,
    upgrade,
    previewRollback,
    rollback,
    repairFromPin,
    verifyIntegrity,
    diagnosticsGlobal,
    diagnosticsContext,
    getConfig,
    setConfig,
    deleteConfig,
    setSecret,
    deleteSecret,
    confirmUrlSecretInheritance,
    canvas: createPluginCanvasRouter(runtime),
  };
}
