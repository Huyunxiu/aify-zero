import { existsSync, mkdirSync } from "node:fs";

import type {
  McpServerConfig,
  PluginHookRuntimeEntry,
  SessionKind,
} from "@workspace/agent";
import type { BotPluginsConfig } from "@workspace/agent-client";
import type {
  CapabilityScope,
  ComponentConfigHealth,
  ConfigFieldSpec,
  PluginHooksSpec,
} from "@workspace/shared/plugin";

import type { ProjectRepository } from "../routers/project/project.repository";
import type { PluginConfigService } from "./config/plugin-config.service";
import {
  SCOPE_RANK,
  resolveActiveInstallIds,
  resolveActiveInstallScope,
} from "./config/scope-resolver";
import type {
  LoadedPluginMcpServer,
  LoadedPluginSkill,
} from "./manifest-loader";
import { pluginMcpServerId } from "./mcp-server-id";
import { PluginSkillSource } from "./plugin-skill-source";
import type { PluginSkillEntry } from "./plugin-skill-source";
import {
  buildPluginMcpServerName,
  resolvePluginMcpRuntimeName,
  suffixMcpServerName,
} from "./plugin.service";
import type { PluginService } from "./plugin.service";
import { createSecretRedactor } from "./secrets/redactor";
import type { SecretRedactor } from "./secrets/redactor";
import type {
  WorkspaceTrustRunEvaluation,
  WorkspaceTrustService,
} from "./trust/workspace-trust.service";

export interface SessionPluginResolution {
  readonly mcpServers: readonly McpServerConfig[];
  readonly skillSource: PluginSkillSource;
  readonly pluginHooks: readonly PluginHookRuntimeEntry[];
  readonly readOnlyDirs: readonly string[];
  readonly writableDirs: readonly string[];
  readonly activeSecretValues: readonly string[];
  readonly redactor: SecretRedactor;
  readonly trustEvaluation: WorkspaceTrustRunEvaluation;
  readonly componentHealth: readonly ComponentConfigHealth[];
}

interface OrderedHookEntry {
  readonly entry: PluginHookRuntimeEntry;
  readonly manifestOrder: number;
}

export interface CreateSessionPluginResolverOptions {
  readonly pluginService: Pick<PluginService, "listLoadedRecords">;
  readonly configService: PluginConfigService;
  readonly trustService: WorkspaceTrustService;
  readonly projects: Pick<ProjectRepository, "findById">;
}

/**
 * Per-session resolver that assembles the effective Plugin Skills, MCP Servers,
 * read-only package mounts, and active Managed Secret redactor for one Run
 * across the three Capability Scopes and Workspace Trust (ADR 0089 §5).
 */
export function createSessionPluginResolver(
  options: CreateSessionPluginResolverOptions
) {
  const { pluginService, configService, trustService, projects } = options;

  return {
    async resolveForSession(input: {
      readonly sessionId: string;
      readonly botId: string;
      readonly botPlugins: BotPluginsConfig;
      readonly projectId?: string;
      readonly sessionKind: SessionKind;
    }): Promise<SessionPluginResolution> {
      const [trustEvaluation, project] = await Promise.all([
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
      ]);

      const loadedRecords = pluginService.listLoadedRecords();
      const activeIds = new Set(
        resolveActiveInstallIds({
          records: loadedRecords.map((item) => item.record),
          botPlugins: input.botPlugins,
          ...(project === null ? {} : { projectPlugins: project.plugins }),
          ...(trustEvaluation.trusted
            ? {
                trustedRepoCanonicalIds:
                  trustEvaluation.repoExternalCanonicalIds,
              }
            : {}),
        })
      );

      const mcpServers: McpServerConfig[] = [];
      const skillEntries: PluginSkillEntry[] = [];
      const hookBundlesByCanonicalId = new Map<
        string,
        { scope: CapabilityScope; entries: OrderedHookEntry[] }
      >();
      const readOnlyDirs: string[] = [];
      const writableDirSet = new Set<string>();
      const activeSecrets = new Set<string>();
      const componentHealth: ComponentConfigHealth[] = [];
      const seenMcpNames = new Set<string>();

      const assemblePluginEntry = async (entry: {
        readonly serverOwnerId: string;
        readonly canonicalId: string;
        readonly pluginName: string;
        readonly scope: CapabilityScope;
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
          botId: input.botId,
          ...(input.projectId === undefined
            ? {}
            : { projectId: input.projectId }),
          ...(repoConfig === undefined ? {} : { repoConfig }),
        });

        componentHealth.push(...runtime.componentHealth);
        for (const secret of runtime.activeSecretValues) {
          activeSecrets.add(secret);
        }

        const pluginHookEntries: OrderedHookEntry[] = runtime.resolvedHooks.map(
          (resolved) => ({
            manifestOrder: resolved.manifestOrder,
            entry: {
              canonicalId: entry.canonicalId,
              pluginName: entry.pluginName,
              scope: entry.scope,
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
            SCOPE_RANK[entry.scope] >= SCOPE_RANK[existing.scope]
          ) {
            hookBundlesByCanonicalId.set(entry.canonicalId, {
              scope: entry.scope,
              entries: pluginHookEntries,
            });
          }
        }

        for (const spec of runtime.readyMcpServers) {
          let name = entry.buildServerName(spec.serverKey);
          if (seenMcpNames.has(name)) {
            name = suffixMcpServerName(
              name,
              `${entry.serverOwnerId}:${spec.serverKey}`
            );
          }
          seenMcpNames.add(name);
          mcpServers.push({
            id: pluginMcpServerId(entry.serverOwnerId, spec.serverKey),
            name,
            enabled: true,
            autoApprove: false,
            exposure: "deferred",
            ...(spec.auth === undefined ? {} : { auth: spec.auth }),
            transport: spec.transport,
          });
        }

        for (const skill of entry.skills) {
          skillEntries.push({
            installId: entry.serverOwnerId,
            canonicalId: entry.canonicalId,
            skill,
          });
        }

        // Mount only the package root (never `format: "path" | "directory"` config values).
        if (existsSync(entry.rootPath)) {
          readOnlyDirs.push(entry.rootPath);
        }
        mkdirSync(entry.pluginDataDir, { recursive: true });
        writableDirSet.add(entry.pluginDataDir);
      };

      const trustedRepoCanonicalIds = trustEvaluation.trusted
        ? trustEvaluation.repoExternalCanonicalIds
        : [];

      for (const { record, snapshot } of loadedRecords) {
        if (!activeIds.has(record.installId)) {
          continue;
        }
        const disabled = new Set(record.disabledComponents);
        const scope = resolveActiveInstallScope({
          record,
          botPlugins: input.botPlugins,
          ...(project ? { projectPlugins: project.plugins } : {}),
          trustedRepoCanonicalIds,
        });

        await assemblePluginEntry({
          serverOwnerId: record.installId,
          canonicalId: record.canonicalId,
          pluginName: snapshot.manifest.displayName ?? snapshot.manifest.name,
          scope,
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
            pluginName: local.manifest.displayName ?? local.manifest.name,
            scope: "project",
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
        readOnlyDirs,
        writableDirs: [...writableDirSet],
        activeSecretValues,
        redactor: createSecretRedactor(activeSecretValues),
        trustEvaluation,
        componentHealth,
      };
    },
  };
}

export type SessionPluginResolver = ReturnType<
  typeof createSessionPluginResolver
>;
