import {
  normalizeScopeRef,
  OPERATOR_SCOPE_ID,
  validateConfigFieldValue,
} from "@workspace/shared/plugin";
import type {
  CapabilityScope,
  ComponentConfigHealth,
  ConfigFieldSpec,
  ConfigFieldValue,
  ManagedSecretStatus,
  PluginHooksSpec,
  PluginScopedConfigView,
  ScopedConfigFieldView,
  UrlSecretCircuitBreaker,
} from "@workspace/shared/plugin";

import { ApiError } from "../../errors";
import type { LoadedPluginMcpServer } from "../manifest-loader";
import type { SecretManager } from "../secrets/secret-manager";
import {
  computeEffectiveConfigFingerprint,
  resolvePluginHooks,
  resolvePluginMcpServer,
  resolvePluginMcpTransportTemplate,
} from "./placeholder-engine";
import type { ResolvedPluginHookEntry } from "./placeholder-engine";
import type { PluginConfigRepository } from "./plugin-config.repository";
import { mergeScopedConfigAndSecrets } from "./scope-resolver";

export interface CreatePluginConfigServiceOptions {
  readonly configRepo: PluginConfigRepository;
  readonly secrets: SecretManager;
}

export interface ResolvedPluginRuntime {
  readonly canonicalId: string;
  readonly readyMcpServers: readonly LoadedPluginMcpServer[];
  readonly readyHooks: PluginHooksSpec;
  readonly resolvedHooks: readonly ResolvedPluginHookEntry[];
  readonly componentHealth: readonly ComponentConfigHealth[];
  readonly urlCircuitBreaker: UrlSecretCircuitBreaker;
  readonly activeSecretValues: readonly string[];
  readonly effectiveConfigFingerprint: string;
  readonly warnings: readonly string[];
}

/**
 * Host service owning flat Plugin configuration, Managed Secrets across the
 * three Capability Scopes, URL-rewrite secret circuit breaking, and
 * component-level placeholder resolution (ADR 0089 §5).
 */
export function createPluginConfigService(
  options: CreatePluginConfigServiceOptions
) {
  const { configRepo, secrets } = options;

  const loadMergedLayers = async (input: {
    readonly canonicalId: string;
    readonly schema: Readonly<Record<string, ConfigFieldSpec>>;
    readonly targetScope: CapabilityScope;
    readonly botId?: string;
    readonly projectId?: string;
    readonly repoConfig?: Readonly<Record<string, unknown>>;
  }) => {
    const [
      operatorConfig,
      operatorSecrets,
      botConfig,
      botSecrets,
      botUrlAck,
      projectLocalConfig,
      projectSecrets,
      projectUrlAck,
    ] = await Promise.all([
      configRepo.listForScope({
        scope: "operator",
        scopeId: OPERATOR_SCOPE_ID,
        canonicalId: input.canonicalId,
      }),
      secrets.resolveAllForScope({
        scope: "operator",
        scopeId: OPERATOR_SCOPE_ID,
        canonicalId: input.canonicalId,
      }),
      input.botId === undefined
        ? Promise.resolve(undefined)
        : configRepo.listForScope({
            scope: "bot",
            scopeId: input.botId,
            canonicalId: input.canonicalId,
          }),
      input.botId === undefined
        ? Promise.resolve(undefined)
        : secrets.resolveAllForScope({
            scope: "bot",
            scopeId: input.botId,
            canonicalId: input.canonicalId,
          }),
      input.botId === undefined
        ? Promise.resolve(null)
        : configRepo.getUrlSecretAck({
            scope: "bot",
            scopeId: input.botId,
            canonicalId: input.canonicalId,
          }),
      input.projectId === undefined
        ? Promise.resolve(undefined)
        : configRepo.listForScope({
            scope: "project",
            scopeId: input.projectId,
            canonicalId: input.canonicalId,
          }),
      input.projectId === undefined
        ? Promise.resolve(undefined)
        : secrets.resolveAllForScope({
            scope: "project",
            scopeId: input.projectId,
            canonicalId: input.canonicalId,
          }),
      input.projectId === undefined
        ? Promise.resolve(null)
        : configRepo.getUrlSecretAck({
            scope: "project",
            scopeId: input.projectId,
            canonicalId: input.canonicalId,
          }),
    ]);

    return mergeScopedConfigAndSecrets({
      schema: input.schema,
      operatorConfig,
      operatorSecrets,
      ...(botConfig === undefined ? {} : { botConfig }),
      ...(botSecrets === undefined ? {} : { botSecrets }),
      ...(input.repoConfig === undefined
        ? {}
        : { projectRepoConfig: input.repoConfig }),
      ...(projectLocalConfig === undefined ? {} : { projectLocalConfig }),
      ...(projectSecrets === undefined ? {} : { projectSecrets }),
      botUrlAckFingerprint: botUrlAck?.urlFingerprint ?? null,
      projectUrlAckFingerprint: projectUrlAck?.urlFingerprint ?? null,
      targetScope: input.targetScope,
    });
  };

  return {
    async setConfigValue(input: {
      readonly scope: CapabilityScope;
      readonly scopeId: string;
      readonly canonicalId: string;
      readonly key: string;
      readonly value: unknown;
      readonly schema?: Readonly<Record<string, ConfigFieldSpec>>;
    }): Promise<ConfigFieldValue> {
      const normalized = normalizeScopeRef(input.scope, input.scopeId);
      const spec = input.schema?.[input.key];
      let validatedValue: ConfigFieldValue;

      if (input.schema !== undefined && spec === undefined) {
        throw new ApiError("PLUGIN_CONFIG_INVALID", {
          data: {
            canonicalId: input.canonicalId,
            key: input.key,
            reason: `Config key "${input.key}" is not declared in the Plugin Manifest.`,
          },
        });
      }

      if (spec !== undefined) {
        const checked = validateConfigFieldValue(spec, input.value);
        if (!checked.ok) {
          throw new ApiError("PLUGIN_CONFIG_INVALID", {
            data: {
              canonicalId: input.canonicalId,
              key: input.key,
              reason: checked.message,
            },
          });
        }
        validatedValue = checked.value;
      } else {
        const checked = validateConfigFieldValue(
          { type: "string" },
          input.value
        );
        if (!checked.ok) {
          throw new ApiError("PLUGIN_CONFIG_INVALID", {
            data: {
              canonicalId: input.canonicalId,
              key: input.key,
              reason: checked.message,
            },
          });
        }
        validatedValue = checked.value;
      }

      await configRepo.setValue({
        scope: normalized.scope,
        scopeId: normalized.scopeId,
        canonicalId: input.canonicalId,
        key: input.key,
        value: validatedValue,
      });
      return validatedValue;
    },

    async deleteConfigValue(input: {
      readonly scope: CapabilityScope;
      readonly scopeId: string;
      readonly canonicalId: string;
      readonly key: string;
    }): Promise<boolean> {
      const normalized = normalizeScopeRef(input.scope, input.scopeId);
      return await configRepo.deleteValue({
        scope: normalized.scope,
        scopeId: normalized.scopeId,
        canonicalId: input.canonicalId,
        key: input.key,
      });
    },

    async setSecretValue(input: {
      readonly scope: CapabilityScope;
      readonly scopeId: string;
      readonly canonicalId: string;
      readonly key: string;
      readonly value: string;
      readonly schema?: Readonly<Record<string, ConfigFieldSpec>>;
    }): Promise<ManagedSecretStatus> {
      const spec = input.schema?.[input.key];
      if (input.schema !== undefined && spec === undefined) {
        throw new ApiError("PLUGIN_SECRET_INVALID", {
          data: {
            canonicalId: input.canonicalId,
            key: input.key,
            reason: `Managed Secret key "${input.key}" is not declared in the Plugin Manifest.`,
          },
        });
      }
      if (spec !== undefined && spec.secret !== true) {
        throw new ApiError("PLUGIN_SECRET_INVALID", {
          data: {
            canonicalId: input.canonicalId,
            key: input.key,
            reason: `Config field "${input.key}" is not declared as secret: true.`,
          },
        });
      }
      const normalized = normalizeScopeRef(input.scope, input.scopeId);
      return await secrets.setEncryptedSecret({
        scope: normalized.scope,
        scopeId: normalized.scopeId,
        canonicalId: input.canonicalId,
        key: input.key,
        value: input.value,
      });
    },

    async bindSecretEnv(input: {
      readonly scope: CapabilityScope;
      readonly scopeId: string;
      readonly canonicalId: string;
      readonly key: string;
      readonly envVarName: string;
      readonly schema?: Readonly<Record<string, ConfigFieldSpec>>;
    }): Promise<ManagedSecretStatus> {
      const spec = input.schema?.[input.key];
      if (input.schema !== undefined && spec === undefined) {
        throw new ApiError("PLUGIN_SECRET_INVALID", {
          data: {
            canonicalId: input.canonicalId,
            key: input.key,
            reason: `Managed Secret key "${input.key}" is not declared in the Plugin Manifest.`,
          },
        });
      }
      if (spec !== undefined && spec.secret !== true) {
        throw new ApiError("PLUGIN_SECRET_INVALID", {
          data: {
            canonicalId: input.canonicalId,
            key: input.key,
            reason: `Config field "${input.key}" is not declared as secret: true.`,
          },
        });
      }
      const normalized = normalizeScopeRef(input.scope, input.scopeId);
      return await secrets.bindEnvSecret({
        scope: normalized.scope,
        scopeId: normalized.scopeId,
        canonicalId: input.canonicalId,
        key: input.key,
        envVarName: input.envVarName,
      });
    },

    async deleteSecret(input: {
      readonly scope: CapabilityScope;
      readonly scopeId: string;
      readonly canonicalId: string;
      readonly key: string;
    }): Promise<boolean> {
      const normalized = normalizeScopeRef(input.scope, input.scopeId);
      return await secrets.deleteSecret({
        scope: normalized.scope,
        scopeId: normalized.scopeId,
        canonicalId: input.canonicalId,
        key: input.key,
      });
    },

    async confirmUrlSecretInheritance(input: {
      readonly scope: CapabilityScope;
      readonly scopeId: string;
      readonly canonicalId: string;
      readonly urlFingerprint: string;
    }): Promise<void> {
      const normalized = normalizeScopeRef(input.scope, input.scopeId);
      if (normalized.scope === "operator") {
        throw new ApiError("PLUGIN_CONFIG_INVALID", {
          data: {
            canonicalId: input.canonicalId,
            reason:
              "URL secret inheritance confirmation applies only to bot or project scopes.",
          },
        });
      }
      await configRepo.setUrlSecretAck({
        scope: normalized.scope,
        scopeId: normalized.scopeId,
        canonicalId: input.canonicalId,
        urlFingerprint: input.urlFingerprint,
      });
    },

    async getScopedConfigView(input: {
      readonly canonicalId: string;
      readonly schema: Readonly<Record<string, ConfigFieldSpec>>;
      readonly scope: CapabilityScope;
      readonly scopeId: string;
      readonly botId?: string;
      readonly projectId?: string;
      readonly repoConfig?: Readonly<Record<string, unknown>>;
      readonly mcpServers?: readonly LoadedPluginMcpServer[];
      readonly hooks?: PluginHooksSpec;
      readonly pluginRoot?: string;
    }): Promise<PluginScopedConfigView> {
      const normalized = normalizeScopeRef(input.scope, input.scopeId);
      const effectiveBotId =
        input.botId ??
        (normalized.scope === "bot" ? normalized.scopeId : undefined);
      const effectiveProjectId =
        input.projectId ??
        (normalized.scope === "project" ? normalized.scopeId : undefined);

      const merged = await loadMergedLayers({
        canonicalId: input.canonicalId,
        schema: input.schema,
        targetScope: normalized.scope,
        ...(effectiveBotId === undefined ? {} : { botId: effectiveBotId }),
        ...(effectiveProjectId === undefined
          ? {}
          : { projectId: effectiveProjectId }),
        ...(input.repoConfig === undefined
          ? {}
          : { repoConfig: input.repoConfig }),
      });

      const fields: ScopedConfigFieldView[] = [];
      for (const field of merged.configFields.values()) {
        fields.push({
          key: field.key,
          spec: field.spec,
          deprecated: field.deprecated,
          ...(field.effectiveValue === undefined
            ? {}
            : { effectiveValue: field.effectiveValue }),
          ...(field.localValue === undefined
            ? {}
            : { localValue: field.localValue }),
          valueOrigin: field.valueOrigin,
        });
      }
      for (const secret of merged.secretFields.values()) {
        const spec = input.schema[secret.key];
        // If a key switched from secret to non-secret in a newer schema, avoid duplicating the active non-secret row.
        if (spec !== undefined && spec.secret !== true) {
          continue;
        }
        fields.push({
          key: secret.key,
          spec: spec ?? { type: "string", secret: true },
          deprecated: spec === undefined,
          valueOrigin:
            secret.status.sourceScope === undefined
              ? "unset"
              : secret.status.sourceScope === "project"
                ? "project-local"
                : secret.status.sourceScope,
          // Never include plaintext values on API responses.
          secretStatus: secret.status,
        });
      }

      const componentHealth: ComponentConfigHealth[] = [];
      const placeholderCtx = {
        configValues: merged.effectiveConfigValues,
        secretValues: merged.effectiveSecretValues,
        blockedSecretKeys: merged.blockedSecretKeys,
      };
      for (const server of input.mcpServers ?? []) {
        componentHealth.push(
          resolvePluginMcpServer(server, placeholderCtx).health
        );
      }
      if (input.hooks) {
        componentHealth.push(
          ...resolvePluginHooks(
            input.hooks,
            placeholderCtx,
            undefined,
            input.pluginRoot
          ).health
        );
      }

      return {
        canonicalId: input.canonicalId,
        scope: normalized.scope,
        scopeId: normalized.scopeId,
        fields,
        urlCircuitBreaker: merged.urlCircuitBreaker,
        componentHealth,
        warnings: merged.warnings,
      };
    },

    async resolvePluginRuntime(input: {
      readonly canonicalId: string;
      readonly schema: Readonly<Record<string, ConfigFieldSpec>>;
      readonly mcpServers: readonly LoadedPluginMcpServer[];
      readonly hooks: PluginHooksSpec;
      readonly botId?: string;
      readonly projectId?: string;
      readonly repoConfig?: Readonly<Record<string, unknown>>;
      readonly disabledHookKeys?: ReadonlySet<string>;
      readonly pluginRoot?: string;
    }): Promise<ResolvedPluginRuntime> {
      const targetScope: CapabilityScope =
        input.projectId !== undefined
          ? "project"
          : input.botId !== undefined
            ? "bot"
            : "operator";

      const merged = await loadMergedLayers({
        canonicalId: input.canonicalId,
        schema: input.schema,
        targetScope,
        ...(input.botId === undefined ? {} : { botId: input.botId }),
        ...(input.projectId === undefined
          ? {}
          : { projectId: input.projectId }),
        ...(input.repoConfig === undefined
          ? {}
          : { repoConfig: input.repoConfig }),
      });

      const placeholderCtx = {
        configValues: merged.effectiveConfigValues,
        secretValues: merged.effectiveSecretValues,
        blockedSecretKeys: merged.blockedSecretKeys,
      };

      const readyMcpServers: LoadedPluginMcpServer[] = [];
      const componentHealth: ComponentConfigHealth[] = [];
      const secretValuesSet = new Set<string>(
        merged.effectiveSecretValues.values()
      );

      for (const server of input.mcpServers) {
        const res = resolvePluginMcpServer(server, placeholderCtx);
        componentHealth.push(res.health);
        for (const s of res.usedSecrets) {
          secretValuesSet.add(s);
        }
        if (res.server !== null) {
          readyMcpServers.push(res.server);
        }
      }

      const hooksRes = resolvePluginHooks(
        input.hooks,
        placeholderCtx,
        input.disabledHookKeys,
        input.pluginRoot
      );
      componentHealth.push(...hooksRes.health);
      for (const s of hooksRes.usedSecrets) {
        secretValuesSet.add(s);
      }

      const effectiveConfigFingerprint = computeEffectiveConfigFingerprint({
        canonicalId: input.canonicalId,
        configValues: merged.effectiveConfigValues,
        secretValues: merged.effectiveSecretValues,
        readyMcpServers,
      });

      return {
        canonicalId: input.canonicalId,
        readyMcpServers,
        readyHooks: hooksRes.readyHooks,
        resolvedHooks: hooksRes.resolvedHooks,
        componentHealth,
        urlCircuitBreaker: merged.urlCircuitBreaker,
        activeSecretValues: [...secretValuesSet],
        effectiveConfigFingerprint,
        warnings: merged.warnings,
      };
    },

    /**
     * Resolve effective non-secret transport templates for one Plugin at a scope.
     *
     * Used before/after config edits so URL/command identity changes invalidate
     * bound Allow Rules even when secret inheritance is temporarily blocked (`needs-config`).
     */
    async resolveScopedTransportTemplates(input: {
      readonly canonicalId: string;
      readonly schema: Readonly<Record<string, ConfigFieldSpec>>;
      readonly mcpServers: readonly LoadedPluginMcpServer[];
      readonly targetScope: CapabilityScope;
      readonly botId?: string;
      readonly projectId?: string;
      readonly repoConfig?: Readonly<Record<string, unknown>>;
    }) {
      const merged = await loadMergedLayers({
        canonicalId: input.canonicalId,
        schema: input.schema,
        targetScope: input.targetScope,
        ...(input.botId === undefined ? {} : { botId: input.botId }),
        ...(input.projectId === undefined
          ? {}
          : { projectId: input.projectId }),
        ...(input.repoConfig === undefined
          ? {}
          : { repoConfig: input.repoConfig }),
      });

      return input.mcpServers.map((server) => ({
        serverKey: server.serverKey,
        auth: server.auth,
        transport: resolvePluginMcpTransportTemplate(
          server,
          merged.effectiveConfigValues
        ),
      }));
    },

    async deleteByScope(input: {
      readonly scope: CapabilityScope;
      readonly scopeId: string;
    }): Promise<void> {
      await Promise.all([
        configRepo.deleteByScope(input),
        secrets.deleteByScope(input),
      ]);
    },

    async deleteByCanonicalId(canonicalId: string): Promise<void> {
      await Promise.all([
        configRepo.deleteByCanonicalId(canonicalId),
        secrets.deleteByCanonicalId(canonicalId),
      ]);
    },

    async listStoredKeysByCanonicalId(canonicalId: string): Promise<string[]> {
      const [configKeys, secretKeys] = await Promise.all([
        configRepo.listKeysByCanonicalId(canonicalId),
        secrets.listKeysByCanonicalId(canonicalId),
      ]);
      return [...new Set([...configKeys, ...secretKeys])].toSorted();
    },
  };
}

export type PluginConfigService = ReturnType<typeof createPluginConfigService>;
