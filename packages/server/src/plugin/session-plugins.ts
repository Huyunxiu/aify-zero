import { existsSync, mkdirSync } from "node:fs";

import type { MCPTransport } from "@ai-sdk/mcp";
import {
  OPERATOR_CREDENTIAL_SCOPE,
  resolveMcpRuntimeMeta,
} from "@workspace/agent";
import type {
  McpCredentialScopeRef,
  McpServerOrigin,
  PluginHookRuntimeEntry,
  RuntimeMcpServer,
  SessionKind,
} from "@workspace/agent";
import type { BotPluginsConfig } from "@workspace/agent-client";
import type {
  CapabilityScope,
  ComponentConfigHealth,
  ConfigFieldSpec,
  InstallRecord,
  PluginHooksSpec,
  UrlSecretCircuitBreaker,
} from "@workspace/shared/plugin";

import type { ProjectRepository } from "../routers/project/project.repository";
import {
  buildBuiltInRuntimeMcpServer,
  listBuiltInServerConfigSpecs,
} from "./builtin-plugins";
import type { BuiltInPluginRegistry } from "./builtin-plugins";
import type { PluginConfigService } from "./config/plugin-config.service";
import {
  SCOPE_RANK,
  resolveActiveInstallScopes,
} from "./config/scope-resolver";
import type {
  LoadedPluginMcpServer,
  LoadedPluginSkill,
} from "./manifest-loader";
import { buildManagedRuntimeMcpServer } from "./mcp-runtime";
import { pluginMcpServerId } from "./mcp-server-id";
import { PluginSkillSource } from "./plugin-skill-source";
import type { PluginSkillEntry } from "./plugin-skill-source";
import {
  buildPluginMcpServerName,
  resolvePluginMcpRuntimeName,
  suffixMcpServerName,
  suggestFreeMcpRuntimeName,
} from "./plugin.service";
import type { PluginService } from "./plugin.service";
import { createSecretRedactor } from "./secrets/redactor";
import type { SecretRedactor } from "./secrets/redactor";
import type {
  WorkspaceTrustRunEvaluation,
  WorkspaceTrustService,
} from "./trust/workspace-trust.service";

/** Structured runtime diagnostic emitted when a managed MCP Server collides on name with another identity. */
export interface McpNameConflictDiagnostic {
  readonly code: "name-conflict";
  readonly runtimeName: string;
  readonly winnerOrigin: McpServerOrigin;
  readonly winnerIdentity: string;
  readonly suspendedOrigin: Exclude<McpServerOrigin, "host">;
  readonly suspendedIdentity: string;
  readonly canonicalId: string;
  readonly serverKey: string;
  readonly suggestedRuntimeName?: string;
}

/** Component configuration health attributed to its owning Plugin and scope. */
export interface ScopedComponentConfigDiagnostic {
  readonly installId?: string;
  readonly canonicalId: string;
  readonly scope: CapabilityScope;
  readonly scopeId: string;
  readonly health: ComponentConfigHealth;
  readonly urlCircuitBreaker: UrlSecretCircuitBreaker;
}

/** One `managed-copy` Install Revision mounted into a session Run for Resource Lease tracking. */
export interface MountedPluginRevision {
  readonly installId: string;
  readonly revision: string;
}

export interface SessionPluginResolution {
  readonly mcpServers: readonly RuntimeMcpServer[];
  readonly skillSource: PluginSkillSource;
  readonly pluginHooks: readonly PluginHookRuntimeEntry[];
  readonly rootPathsByCanonical: ReadonlyMap<string, string>;
  readonly readOnlyDirs: readonly string[];
  readonly writableDirs: readonly string[];
  readonly mountedRevisions: readonly MountedPluginRevision[];
  readonly activeSecretValues: readonly string[];
  readonly redactor: SecretRedactor;
  readonly trustEvaluation: WorkspaceTrustRunEvaluation;
  readonly componentHealth: readonly ComponentConfigHealth[];
  readonly scopedComponentDiagnostics: readonly ScopedComponentConfigDiagnostic[];
  readonly unhealthyRecords: readonly {
    readonly record: InstallRecord;
    readonly scope: CapabilityScope;
  }[];
}

interface OrderedHookEntry {
  readonly entry: PluginHookRuntimeEntry;
  readonly manifestOrder: number;
}

export interface CreateSessionPluginResolverOptions {
  readonly pluginService: Pick<
    PluginService,
    "listLoadedRecords" | "listAllRecords"
  >;
  readonly configService: PluginConfigService;
  readonly trustService: WorkspaceTrustService;
  readonly projects: Pick<ProjectRepository, "findById">;
  readonly listDirectExposureMcpIds?: () =>
    | Promise<readonly string[]>
    | readonly string[];
  readonly builtInPlugins?: BuiltInPluginRegistry;
  readonly listAncestorSessionIds?: (sessionId: string) => Promise<string[]>;
  readonly registerInProcessTransport?: (
    key: string,
    factory: () => MCPTransport
  ) => void;
}

function toSkillCategory(scope: CapabilityScope): "project" | "bot" | "global" {
  return scope === "operator" ? "global" : scope;
}

function toCredentialScope(
  scope: CapabilityScope,
  input: { readonly botId: string; readonly projectId?: string }
): McpCredentialScopeRef {
  if (scope === "project" && input.projectId !== undefined) {
    return { scope: "project", scopeId: input.projectId };
  }
  if (scope === "bot") {
    return { scope: "bot", scopeId: input.botId };
  }
  return OPERATOR_CREDENTIAL_SCOPE;
}

/**
 * Single authoritative merger between `host` MCP Servers and managed (`plugin` / `registry`) MCP Servers.
 *
 * Rules (ADR 0089 §6.2):
 * - `host` servers are NEVER silently shadowed or replaced.
 * - Any managed server whose runtime name collides with a `host` server (or with another
 *   distinct standalone `registry` server) is suspended and produces a `name-conflict` diagnostic.
 * - Two `plugin` servers whose derived names collide auto-suffix with a deterministic 4-hex hash;
 *   if even the suffixed name collides, it suspends with `name-conflict`.
 */
export function mergeHostAndManagedMcpServers(input: {
  readonly hostServers: readonly RuntimeMcpServer[];
  readonly managedServers: readonly RuntimeMcpServer[];
}): {
  readonly effectiveServers: RuntimeMcpServer[];
  readonly conflicts: McpNameConflictDiagnostic[];
} {
  const effectiveServers: RuntimeMcpServer[] = [...input.hostServers];
  const conflicts: McpNameConflictDiagnostic[] = [];
  const winnerByName = new Map<
    string,
    {
      readonly origin: "host" | "builtin" | "registry" | "plugin";
      readonly identity: string;
    }
  >();

  for (const host of input.hostServers) {
    if (!host.enabled) {
      continue;
    }
    const meta = resolveMcpRuntimeMeta(host);
    winnerByName.set(host.name, {
      origin: meta.origin,
      identity: meta.serverIdentity,
    });
  }

  for (const managed of input.managedServers) {
    if (!managed.enabled) {
      continue;
    }
    const meta = resolveMcpRuntimeMeta(managed);
    const managedOrigin: "builtin" | "registry" | "plugin" =
      meta.origin === "registry"
        ? "registry"
        : meta.origin === "builtin"
          ? "builtin"
          : "plugin";
    const existing = winnerByName.get(managed.name);

    if (existing === undefined) {
      winnerByName.set(managed.name, {
        origin: managedOrigin,
        identity: meta.serverIdentity,
      });
      effectiveServers.push(managed);
      continue;
    }

    // Never shadow a `host` server. Suspend colliding managed servers with a structured diagnostic.
    if (
      existing.origin === "host" ||
      managedOrigin === "registry" ||
      managedOrigin === "builtin"
    ) {
      const takenNames = new Set(winnerByName.keys());
      const suggested =
        managedOrigin === "registry"
          ? suggestFreeMcpRuntimeName(
              managed.name,
              takenNames,
              `${meta.canonicalId ?? managed.id}:${meta.serverKey ?? managed.name}`
            )
          : undefined;
      conflicts.push({
        code: "name-conflict",
        runtimeName: managed.name,
        winnerOrigin: existing.origin,
        winnerIdentity: existing.identity,
        suspendedOrigin: managedOrigin === "builtin" ? "plugin" : managedOrigin,
        suspendedIdentity: meta.serverIdentity,
        canonicalId: meta.canonicalId ?? managed.id,
        serverKey: meta.serverKey ?? managed.name,
        ...(suggested === undefined ? {} : { suggestedRuntimeName: suggested }),
      });
      continue;
    }

    // Two distinct plugins collided post-normalization: try deterministic 4-hex suffixing.
    const suffixed = suffixMcpServerName(
      managed.name,
      `${meta.serverIdentity}:${meta.canonicalId ?? managed.id}`
    );
    const suffixedCollision = winnerByName.get(suffixed);
    if (suffixedCollision !== undefined) {
      conflicts.push({
        code: "name-conflict",
        runtimeName: managed.name,
        winnerOrigin: suffixedCollision.origin,
        winnerIdentity: suffixedCollision.identity,
        suspendedOrigin: managedOrigin,
        suspendedIdentity: meta.serverIdentity,
        canonicalId: meta.canonicalId ?? managed.id,
        serverKey: meta.serverKey ?? managed.name,
      });
      continue;
    }

    winnerByName.set(suffixed, {
      origin: managedOrigin,
      identity: meta.serverIdentity,
    });
    effectiveServers.push({
      ...managed,
      name: suffixed,
    });
  }

  return { effectiveServers, conflicts };
}

/**
 * Per-session resolver that assembles the effective Plugin Skills, MCP Servers,
 * read-only package mounts, and active Managed Secret redactor for one Run
 * across the three Capability Scopes and Workspace Trust (ADR 0089 §5, §6).
 */
export function createSessionPluginResolver(
  options: CreateSessionPluginResolverOptions
) {
  const {
    pluginService,
    configService,
    trustService,
    projects,
    listDirectExposureMcpIds,
    builtInPlugins,
    listAncestorSessionIds,
    registerInProcessTransport,
  } = options;

  return {
    async resolveForSession(input: {
      readonly sessionId: string;
      readonly botId: string;
      readonly botPlugins: BotPluginsConfig;
      readonly projectId?: string;
      readonly sessionKind: SessionKind;
    }): Promise<SessionPluginResolution> {
      const [trustEvaluation, project, directExposureIds] = await Promise.all([
        trustService.evaluateForRun({
          ...(input.projectId === undefined
            ? {}
            : { projectId: input.projectId }),
          sessionId: input.sessionId,
          unattended: input.sessionKind === "automation",
        }),
        input.projectId === undefined
          ? Promise.resolve(null)
          : projects.findById(input.projectId),
        listDirectExposureMcpIds?.() ?? Promise.resolve([]),
      ]);
      const directExposureSet = new Set(directExposureIds);

      const loadedRecords = pluginService.listLoadedRecords();
      const allRecords = pluginService.listAllRecords();
      const activeScopes = resolveActiveInstallScopes({
        records: loadedRecords.map((item) => item.record),
        botPlugins: input.botPlugins,
        ...(project === null ? {} : { projectPlugins: project.plugins }),
        ...(trustEvaluation.trusted
          ? {
              trustedRepoCanonicalIds: trustEvaluation.repoExternalCanonicalIds,
            }
          : {}),
      });

      // Compute which quarantined or broken records would apply to this context so
      // contextual diagnostics surface them accurately.
      const hypotheticalScopes = resolveActiveInstallScopes({
        records: allRecords.map(({ record }) =>
          record.status === "active"
            ? record
            : { ...record, status: "active" as const }
        ),
        botPlugins: input.botPlugins,
        ...(project === null ? {} : { projectPlugins: project.plugins }),
        ...(trustEvaluation.trusted
          ? {
              trustedRepoCanonicalIds: trustEvaluation.repoExternalCanonicalIds,
            }
          : {}),
      });
      const unhealthyRecords: {
        readonly record: InstallRecord;
        readonly scope: CapabilityScope;
      }[] = [];
      for (const { record } of allRecords) {
        if (!record.enabled || record.status === "active") {
          continue;
        }
        const scope = hypotheticalScopes.get(record.installId);
        if (scope !== undefined) {
          unhealthyRecords.push({ record, scope });
        }
      }

      const mcpServers: RuntimeMcpServer[] = [];
      const skillEntries: PluginSkillEntry[] = [];
      const hookBundlesByCanonicalId = new Map<
        string,
        { scope: CapabilityScope; entries: OrderedHookEntry[] }
      >();
      const readOnlyDirs: string[] = [];
      const rootPathsByCanonical = new Map<string, string>();
      const writableDirSet = new Set<string>();
      const mountedRevisions: MountedPluginRevision[] = [];
      const activeSecrets = new Set<string>();
      const componentHealth: ComponentConfigHealth[] = [];
      const scopedComponentDiagnostics: ScopedComponentConfigDiagnostic[] = [];

      const assemblePluginEntry = async (entry: {
        readonly installId?: string;
        readonly serverOwnerId: string;
        readonly canonicalId: string;
        readonly pluginName: string;
        readonly recordKind: "plugin" | "skill" | "mcp-server" | "theme";
        readonly isRepoLocal: boolean;
        readonly activeScope: CapabilityScope;
        readonly rootPath: string;
        readonly pluginDataDir: string;
        readonly disabledComponents?: ReadonlySet<string>;
        readonly schema: Readonly<Record<string, ConfigFieldSpec>>;
        readonly mcpSpecs: readonly LoadedPluginMcpServer[];
        readonly hooks: PluginHooksSpec;
        readonly skills: readonly LoadedPluginSkill[];
        readonly buildServerName: (serverKey: string) => string;
      }): Promise<void> => {
        const repoConfig = trustEvaluation.trusted
          ? trustEvaluation.repoConfigByCanonicalId.get(entry.canonicalId)
          : undefined;
        const runtime = await configService.resolvePluginRuntime({
          canonicalId: entry.canonicalId,
          schema: entry.schema,
          mcpServers: entry.mcpSpecs,
          hooks: entry.hooks,
          ...(entry.disabledComponents === undefined
            ? {}
            : { disabledHookKeys: entry.disabledComponents }),
          pluginRoot: entry.rootPath,
          botId: input.botId,
          ...(input.projectId === undefined
            ? {}
            : { projectId: input.projectId }),
          ...(repoConfig === undefined ? {} : { repoConfig }),
        });

        const diagScopeId =
          entry.activeScope === "project" && input.projectId !== undefined
            ? input.projectId
            : entry.activeScope === "bot"
              ? input.botId
              : "operator";
        componentHealth.push(...runtime.componentHealth);
        for (const health of runtime.componentHealth) {
          scopedComponentDiagnostics.push({
            ...(entry.installId === undefined
              ? {}
              : { installId: entry.installId }),
            canonicalId: entry.canonicalId,
            scope: entry.activeScope,
            scopeId: diagScopeId,
            health,
            urlCircuitBreaker: runtime.urlCircuitBreaker,
          });
        }
        for (const secret of runtime.activeSecretValues) {
          activeSecrets.add(secret);
        }

        const pluginHookEntries: OrderedHookEntry[] = runtime.resolvedHooks.map(
          (resolved) => ({
            manifestOrder: resolved.manifestOrder,
            entry: {
              ...(entry.installId === undefined
                ? {}
                : { installId: entry.installId }),
              canonicalId: entry.canonicalId,
              pluginName: entry.pluginName,
              scope: entry.activeScope,
              hookKey: resolved.hookKey,
              ...(resolved.hookId === undefined
                ? {}
                : { hookId: resolved.hookId }),
              event: resolved.event,
              pluginRoot: entry.rootPath,
              pluginDataDir: entry.pluginDataDir,
              ...(resolved.handler === undefined
                ? {}
                : { handler: resolved.handler }),
              ...(resolved.needsConfigBlocking === undefined
                ? {}
                : { needsConfigBlocking: resolved.needsConfigBlocking }),
            },
          })
        );

        if (pluginHookEntries.length > 0) {
          const existing = hookBundlesByCanonicalId.get(entry.canonicalId);
          if (
            !existing ||
            SCOPE_RANK[entry.activeScope] >= SCOPE_RANK[existing.scope]
          ) {
            hookBundlesByCanonicalId.set(entry.canonicalId, {
              scope: entry.activeScope,
              entries: pluginHookEntries,
            });
          }
        }

        const credentialScope = toCredentialScope(entry.activeScope, input);
        rootPathsByCanonical.set(entry.canonicalId, entry.rootPath);

        const { rootPath } = entry;
        for (const spec of runtime.readyMcpServers) {
          const serverId = pluginMcpServerId(
            entry.serverOwnerId,
            spec.serverKey
          );
          mcpServers.push(
            buildManagedRuntimeMcpServer({
              serverOwnerId: entry.serverOwnerId,
              canonicalId: entry.canonicalId,
              serverKey: spec.serverKey,
              name: entry.buildServerName(spec.serverKey),
              recordKind: entry.recordKind,
              isRepoLocal: entry.isRepoLocal,
              enabled: true,
              exposure: directExposureSet.has(serverId) ? "direct" : "deferred",
              ...(spec.auth === undefined ? {} : { auth: spec.auth }),
              transport: spec.transport,
              credentialScope,
              effectiveConfigFingerprint: runtime.effectiveConfigFingerprint,
              rootPath,
            })
          );
        }

        const skillOrigin: "registry" | "plugin" =
          entry.recordKind === "skill" ? "registry" : "plugin";
        const skillCategory = toSkillCategory(entry.activeScope);

        for (const skill of entry.skills) {
          skillEntries.push({
            installId: entry.serverOwnerId,
            canonicalId: entry.canonicalId,
            pluginName: entry.pluginName,
            origin: skillOrigin,
            category: skillCategory,
            skill,
          });
        }

        // Only repo-local plugins live on the Project's Computer; Brain-installed
        // plugins and Brain Skills are served from the Brain and never mounted
        // into the session Sandbox (ADR-0099).
        if (entry.isRepoLocal && existsSync(entry.rootPath)) {
          readOnlyDirs.push(entry.rootPath);
        }
        mkdirSync(entry.pluginDataDir, { recursive: true });
        writableDirSet.add(entry.pluginDataDir);
      };

      if (builtInPlugins !== undefined) {
        const ancestorSessionIds =
          listAncestorSessionIds !== undefined
            ? await listAncestorSessionIds(input.sessionId)
            : [];
        for (const def of builtInPlugins.list()) {
          if (!builtInPlugins.isEnabled(def.canonicalId)) {
            continue;
          }
          const installId = `builtin:${def.canonicalId}`;
          if (input.botPlugins.disabledInstallIds.includes(installId)) {
            continue;
          }
          if (
            input.botPlugins.mode === "selected" &&
            !input.botPlugins.installIds.includes(installId)
          ) {
            continue;
          }
          rootPathsByCanonical.set(
            def.canonicalId,
            def.rootPath ?? def.dataDir
          );
          const disabled = new Set(
            builtInPlugins.getDisabledComponents(def.canonicalId)
          );
          const serverSpecs = listBuiltInServerConfigSpecs(def, disabled);
          const repoConfig = trustEvaluation.trusted
            ? trustEvaluation.repoConfigByCanonicalId.get(def.canonicalId)
            : undefined;
          const resolvedBuiltIn =
            await configService.resolveBuiltInPluginRuntime({
              canonicalId: def.canonicalId,
              schema: def.manifest.config ?? {},
              serverSpecs,
              botId: input.botId,
              ...(input.projectId === undefined
                ? {}
                : { projectId: input.projectId }),
              ...(repoConfig === undefined ? {} : { repoConfig }),
            });
          for (const secret of resolvedBuiltIn.activeSecretValues) {
            activeSecrets.add(secret);
          }
          const builtInScope: CapabilityScope =
            input.projectId !== undefined ? "project" : "bot";
          const builtInScopeId = input.projectId ?? input.botId;
          for (const health of resolvedBuiltIn.componentHealth) {
            componentHealth.push(health);
            scopedComponentDiagnostics.push({
              installId,
              canonicalId: def.canonicalId,
              scope: builtInScope,
              scopeId: builtInScopeId,
              health,
              urlCircuitBreaker: resolvedBuiltIn.urlCircuitBreaker,
            });
          }
          for (const skill of def.skills ?? []) {
            if (disabled.has(`skill:${skill.name}`)) {
              continue;
            }
            skillEntries.push({
              installId,
              canonicalId: def.canonicalId,
              pluginName: def.manifest.name,
              origin: "plugin",
              category: "global",
              skill,
            });
          }
          for (const [serverKey, srv] of Object.entries(
            def.inProcessServers ?? {}
          )) {
            if (disabled.has(`mcp:${serverKey}`)) {
              continue;
            }
            if (!resolvedBuiltIn.readyServerKeys.has(serverKey)) {
              continue;
            }
            const transportKey = `builtin:${def.canonicalId}:${serverKey}:${input.sessionId}`;
            const runtimeServer = buildBuiltInRuntimeMcpServer({
              definition: def,
              serverKey,
              transportKey,
              effectiveConfigFingerprint:
                resolvedBuiltIn.effectiveConfigFingerprint,
              exposure: srv.exposure ?? "direct",
            });
            const registeredKey =
              runtimeServer.runtime?.inProcessTransportKey ?? transportKey;
            registerInProcessTransport?.(registeredKey, () =>
              srv.createTransport({
                sessionId: input.sessionId,
                ancestorSessionIds,
                botId: input.botId,
                ...(input.projectId === undefined
                  ? {}
                  : { projectId: input.projectId }),
                workspaceDir: def.dataDir,
                config: resolvedBuiltIn.configValues,
                secrets: resolvedBuiltIn.secretValues,
              })
            );
            mcpServers.push(runtimeServer);
          }
          mkdirSync(def.dataDir, { recursive: true });
          writableDirSet.add(def.dataDir);
        }
      }

      for (const { record, snapshot } of loadedRecords) {
        const activeScope = activeScopes.get(record.installId);
        if (activeScope === undefined) {
          continue;
        }
        const disabled = new Set(record.disabledComponents);

        if (record.installMode === "managed-copy") {
          mountedRevisions.push({
            installId: record.installId,
            revision: record.activeRevision,
          });
        }

        await assemblePluginEntry({
          installId: record.installId,
          serverOwnerId: record.installId,
          canonicalId: record.canonicalId,
          pluginName: snapshot.manifest.name,
          recordKind: record.kind,
          isRepoLocal: false,
          activeScope,
          rootPath: snapshot.rootPath,
          pluginDataDir: snapshot.dataDir,
          disabledComponents: disabled,
          schema: snapshot.manifest.config ?? {},
          mcpSpecs: snapshot.mcpServers.filter(
            (s) => !disabled.has(`mcp:${s.serverKey}`)
          ),
          hooks: snapshot.hooks,
          skills: snapshot.skills.filter(
            (skill) => !disabled.has(`skill:${skill.name}`)
          ),
          buildServerName: (serverKey) =>
            resolvePluginMcpRuntimeName({
              kind: record.kind,
              canonicalId: record.canonicalId,
              pluginName: snapshot.manifest.name,
              serverKey,
              serverCount: snapshot.mcpServers.length,
              runtimeName: record.runtimeName,
            }),
        });
      }

      if (trustEvaluation.trusted) {
        for (const local of trustEvaluation.repoLocalPlugins) {
          await assemblePluginEntry({
            serverOwnerId: local.canonicalId,
            canonicalId: local.canonicalId,
            pluginName: local.manifest.name,
            recordKind: "plugin",
            isRepoLocal: true,
            activeScope: "project",
            rootPath: local.rootPath,
            pluginDataDir: local.pluginDataDir,
            schema: local.manifest.config ?? {},
            mcpSpecs: local.mcpServers,
            hooks: local.hooks,
            skills: local.skills,
            buildServerName: (serverKey) =>
              buildPluginMcpServerName({
                canonicalId: local.canonicalId,
                pluginName: local.manifest.name,
                serverKey,
                serverCount: local.mcpServers.length,
              }),
          });
        }
      }

      const pluginHooks = [...hookBundlesByCanonicalId.values()]
        .flatMap((bundle) => bundle.entries)
        .toSorted(
          (a, b) =>
            SCOPE_RANK[a.entry.scope] - SCOPE_RANK[b.entry.scope] ||
            a.entry.canonicalId.localeCompare(b.entry.canonicalId) ||
            a.manifestOrder - b.manifestOrder
        )
        .map((item) => item.entry);

      const activeSecretValues = [...activeSecrets];
      return {
        mcpServers,
        skillSource: new PluginSkillSource(() => skillEntries),
        pluginHooks,
        rootPathsByCanonical,
        readOnlyDirs,
        writableDirs: [...writableDirSet],
        mountedRevisions,
        activeSecretValues,
        redactor: createSecretRedactor(activeSecretValues),
        trustEvaluation,
        componentHealth,
        scopedComponentDiagnostics,
        unhealthyRecords,
      };
    },
  };
}

export type SessionPluginResolver = ReturnType<
  typeof createSessionPluginResolver
>;
