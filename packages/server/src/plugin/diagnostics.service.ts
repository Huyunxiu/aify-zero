import {
  BuiltinSkillSource,
  FileSystemSkillSource,
  resolveMcpRuntimeMeta,
  toHostRuntimeMcpServer,
} from "@workspace/agent";
import type { SessionKind, SkillSource } from "@workspace/agent";
import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { resolveSkillCatalog } from "@workspace/agent/skill";
import type { SkillInfo } from "@workspace/agent/skill";
import type {
  CapabilityScope,
  InstallRecord,
  PluginDiagnosticAction,
  PluginDiagnosticItem,
  PluginDiagnosticsReport,
} from "@workspace/shared/plugin";

import { ApiError } from "../errors";
import { resolveEffectiveMcpServers } from "../mcp/effective";
import type { McpHost } from "../mcp/host";
import type { ProjectRepository } from "../routers/project/project.repository";
import type { SettingsService } from "../routers/settings/settings.service";
import { createSessionSkillSources } from "../session/directories";
import type { SessionDirectoryResolver } from "../session/directories";
import type { SQLiteStore } from "../storage/sqlite-store";
import { listBuiltInServerConfigSpecs } from "./builtin-plugins";
import type { BuiltInPluginRegistry } from "./builtin-plugins";
import type { PluginConfigService } from "./config/plugin-config.service";
import { parsePluginMcpServerId } from "./mcp-server-id";
import type { PluginService } from "./plugin.service";
import { mergeHostAndManagedMcpServers } from "./session-plugins";
import type {
  McpNameConflictDiagnostic,
  ScopedComponentConfigDiagnostic,
  SessionPluginResolver,
} from "./session-plugins";

export interface CreatePluginDiagnosticsServiceOptions {
  readonly pluginService: Pick<
    PluginService,
    "listAllRecords" | "getActiveMcpServers" | "skillSource"
  >;
  readonly builtInPlugins?: BuiltInPluginRegistry;
  readonly configService: Pick<
    PluginConfigService,
    "resolvePluginRuntime" | "resolveBuiltInPluginRuntime"
  >;
  readonly mcpHost: Pick<
    McpHost,
    "listOpenCircuitBreakers" | "statusesWithAuth"
  >;
  readonly settings: Pick<SettingsService, "getUserSettings">;
  readonly resolveDirectories: SessionDirectoryResolver;
  readonly sessionPluginResolver: Pick<
    SessionPluginResolver,
    "resolveForSession"
  >;
  readonly projects: Pick<ProjectRepository, "findById">;
  readonly store: Pick<SQLiteStore, "getSessionById">;
  readonly skillHomeDir?: string;
}

export interface ContextDiagnosticsInput {
  readonly sessionId?: string;
  readonly botId?: string;
  readonly projectId?: string;
}

function toScopeFromSkillCategory(
  category: SkillInfo["category"]
): CapabilityScope {
  if (category === "project") {
    return "project";
  }
  if (category === "bot") {
    return "bot";
  }
  return "operator";
}

function summarizeReport(
  items: readonly PluginDiagnosticItem[]
): PluginDiagnosticsReport["summary"] {
  const byCode: Record<string, number> = {};
  let notices = 0;
  let alerts = 0;
  for (const item of items) {
    if (item.severity === "notice") {
      notices += 1;
    } else {
      alerts += 1;
    }
    byCode[item.code] = (byCode[item.code] ?? 0) + 1;
  }
  return {
    total: items.length,
    notices,
    alerts,
    byCode,
  };
}

async function collectSkills(
  sources: readonly SkillSource[],
  projectDir: string
) {
  const batches = await Promise.all(
    sources.map((source) => source.load({ projectDir }))
  );
  return batches.flat();
}

function appendSkillDiagnostics(
  items: PluginDiagnosticItem[],
  catalog: ReturnType<typeof resolveSkillCatalog>
): void {
  for (const { skill, winner } of catalog.shadowed) {
    const scope = toScopeFromSkillCategory(winner.category);
    const winnerOrigin =
      winner.origin ?? (winner.category === "builtin" ? "builtin" : "host");
    const shadowedOrigin =
      skill.origin ?? (skill.category === "builtin" ? "builtin" : "host");
    const canonicalId = skill.packageIdentity?.canonicalId;
    const installId = skill.packageIdentity?.installId;
    const actions: PluginDiagnosticAction[] = [];

    if (winnerOrigin === "host" && winner.category === "global") {
      actions.push({
        kind: "disable-local-override",
        label: `Disable local host override "${winner.name}"`,
        skillName: winner.name,
      });
    }

    items.push({
      id: `shadowed:${skill.originalName ?? skill.name}:${skill.location}:${winner.location}`,
      severity: "notice",
      code: "shadowed",
      scope,
      title: `Skill "${skill.originalName ?? skill.name}" shadowed`,
      message: `${winnerOrigin} Skill "${winner.name}" (${winner.category}) overrides ${shadowedOrigin} Skill "${skill.name}" (${skill.category}).`,
      ...(canonicalId === undefined ? {} : { canonicalId }),
      ...(installId === undefined ? {} : { installId }),
      componentType: "skill",
      componentKey: `skill:${skill.originalName ?? skill.name}`,
      details: {
        skillName: skill.originalName ?? skill.name,
        winnerOrigin,
        winnerScope: winner.category,
        winnerName: winner.name,
        winnerLocation: winner.location,
        shadowedOrigin,
        shadowedScope: skill.category,
        shadowedLocation: skill.location,
      },
      actions,
    });
  }

  for (const { skill, originalName } of catalog.disambiguated) {
    const scope = toScopeFromSkillCategory(skill.category);
    const canonicalId = skill.packageIdentity?.canonicalId;
    const installId = skill.packageIdentity?.installId;
    const actions: PluginDiagnosticAction[] = [];
    if (installId !== undefined) {
      actions.push({
        kind: "disable-component",
        label: `Disable Skill "${originalName}" in ${canonicalId ?? installId}`,
        installId,
        ...(canonicalId === undefined ? {} : { canonicalId }),
        componentKey: `skill:${originalName}`,
      });
    }

    items.push({
      id: `disambiguated:${skill.name}:${canonicalId ?? skill.location}`,
      severity: "notice",
      code: "disambiguated",
      scope,
      title: `Skill "${originalName}" auto-prefixed as "${skill.name}"`,
      message: `Managed Skill "${originalName}" from ${canonicalId ?? skill.dir} collided with another package and is exposed as "${skill.name}".`,
      ...(canonicalId === undefined ? {} : { canonicalId }),
      ...(installId === undefined ? {} : { installId }),
      componentType: "skill",
      componentKey: `skill:${originalName}`,
      details: {
        originalName,
        resolvedName: skill.name,
        origin: skill.origin ?? "plugin",
        qualifiedNames: skill.qualifiedNames ?? [],
      },
      actions,
    });
  }
}

function appendMcpConflictDiagnostics(
  items: PluginDiagnosticItem[],
  conflicts: readonly McpNameConflictDiagnostic[],
  scope: CapabilityScope,
  recordsByCanonical: ReadonlyMap<string, InstallRecord>
): void {
  for (const conflict of conflicts) {
    const rec = recordsByCanonical.get(conflict.canonicalId);
    const actions: PluginDiagnosticAction[] = [];
    if (
      rec !== undefined &&
      conflict.suspendedOrigin === "registry" &&
      conflict.suggestedRuntimeName !== undefined
    ) {
      actions.push({
        kind: "rename-runtime-name",
        label: `Rename to "${conflict.suggestedRuntimeName}"`,
        installId: rec.installId,
        canonicalId: rec.canonicalId,
        suggestedRuntimeName: conflict.suggestedRuntimeName,
      });
    }
    if (rec !== undefined) {
      actions.push(
        {
          kind: "disable-component",
          label: `Disable MCP "${conflict.serverKey}"`,
          installId: rec.installId,
          canonicalId: rec.canonicalId,
          componentKey: `mcp:${conflict.serverKey}`,
        },
        {
          kind: "disable-plugin",
          label: `Disable "${rec.canonicalId}"`,
          installId: rec.installId,
          canonicalId: rec.canonicalId,
        }
      );
    }

    items.push({
      id: `name-conflict:${conflict.runtimeName}:${conflict.suspendedIdentity}`,
      severity: "alert",
      code: "name-conflict",
      scope,
      title: `MCP Server name conflict on "${conflict.runtimeName}"`,
      message: `${conflict.suspendedOrigin} MCP Server "${conflict.canonicalId}" (${conflict.serverKey}) was suspended because "${conflict.runtimeName}" is already claimed by ${conflict.winnerOrigin} (${conflict.winnerIdentity}).`,
      canonicalId: conflict.canonicalId,
      ...(rec === undefined ? {} : { installId: rec.installId }),
      componentType: "mcp",
      componentKey: `mcp:${conflict.serverKey}`,
      details: {
        runtimeName: conflict.runtimeName,
        winnerOrigin: conflict.winnerOrigin,
        winnerIdentity: conflict.winnerIdentity,
        suspendedOrigin: conflict.suspendedOrigin,
        suspendedIdentity: conflict.suspendedIdentity,
        ...(conflict.suggestedRuntimeName === undefined
          ? {}
          : { suggestedRuntimeName: conflict.suggestedRuntimeName }),
      },
      actions,
    });
  }
}

function appendRecordStatusDiagnostic(
  items: PluginDiagnosticItem[],
  record: InstallRecord,
  scope: CapabilityScope
): void {
  if (record.status === "quarantined") {
    const actions: PluginDiagnosticAction[] = [
      {
        kind: "refetch-pin",
        label: "Re-fetch original pin",
        installId: record.installId,
        canonicalId: record.canonicalId,
      },
    ];
    if (record.previousRevision !== null) {
      actions.push({
        kind: "rollback",
        label: "Rollback to previous version",
        installId: record.installId,
        canonicalId: record.canonicalId,
      });
    }
    items.push({
      id: `quarantined:${record.installId}`,
      severity: "alert",
      code: "quarantined",
      scope,
      title: `Plugin "${record.canonicalId}" is quarantined`,
      message:
        record.errorSummary ??
        `Managed Install Revision "${record.activeRevision}" failed integrity verification and all components are blocked.`,
      canonicalId: record.canonicalId,
      installId: record.installId,
      componentType: "plugin",
      details: {
        activeRevision: record.activeRevision,
        hasPreviousRevision: record.previousRevision !== null,
      },
      actions,
    });
    return;
  }

  if (record.status === "broken") {
    items.push({
      id: `broken:${record.installId}`,
      severity: "alert",
      code: "broken",
      scope,
      title: `Plugin "${record.canonicalId}" failed to load`,
      message:
        record.errorSummary ??
        `Plugin "${record.canonicalId}" could not be loaded from disk.`,
      canonicalId: record.canonicalId,
      installId: record.installId,
      componentType: "plugin",
      actions: [
        {
          kind: "reload-plugin",
          label: "Reload plugin",
          installId: record.installId,
          canonicalId: record.canonicalId,
        },
        {
          kind: "disable-plugin",
          label: "Disable plugin",
          installId: record.installId,
          canonicalId: record.canonicalId,
        },
      ],
    });
  }
}

function appendNeedsConfigDiagnostics(
  items: PluginDiagnosticItem[],
  entries: readonly ScopedComponentConfigDiagnostic[]
): void {
  for (const entry of entries) {
    if (entry.health.state === "ready") {
      continue;
    }
    const blocking = entry.health.state === "needs-config-blocking";
    const actions: PluginDiagnosticAction[] = [
      {
        kind: "open-config",
        label: "Configure plugin",
        ...(entry.installId === undefined
          ? {}
          : { installId: entry.installId }),
        canonicalId: entry.canonicalId,
        componentKey: entry.health.componentKey,
        scope: entry.scope,
        scopeId: entry.scopeId,
      },
    ];
    if (
      entry.health.blockedSecretKeys.length > 0 &&
      entry.urlCircuitBreaker.active &&
      !entry.urlCircuitBreaker.confirmed &&
      entry.urlCircuitBreaker.urlFingerprint !== undefined &&
      entry.urlCircuitBreaker.overridingScope !== undefined &&
      entry.urlCircuitBreaker.overridingScope !== "operator"
    ) {
      actions.push({
        kind: "confirm-url-secret-inheritance",
        label: "Confirm secret inheritance for overridden URL",
        ...(entry.installId === undefined
          ? {}
          : { installId: entry.installId }),
        canonicalId: entry.canonicalId,
        scope: entry.urlCircuitBreaker.overridingScope,
        scopeId: entry.scopeId,
        urlFingerprint: entry.urlCircuitBreaker.urlFingerprint,
      });
    }

    items.push({
      id: `needs-config:${entry.canonicalId}:${entry.scope}:${entry.health.componentKey}`,
      severity: "alert",
      code: "needs-config",
      scope: entry.scope,
      title: blocking
        ? `Guard hook "${entry.health.componentKey}" requires configuration (blocking)`
        : `Component "${entry.health.componentKey}" needs configuration`,
      message:
        entry.health.reason ??
        `Missing required configuration for "${entry.health.componentKey}" in "${entry.canonicalId}".`,
      canonicalId: entry.canonicalId,
      ...(entry.installId === undefined ? {} : { installId: entry.installId }),
      componentType: entry.health.componentType,
      componentKey: entry.health.componentKey,
      blocking,
      details: {
        state: entry.health.state,
        missingKeys: entry.health.missingKeys,
        blockedSecretKeys: entry.health.blockedSecretKeys,
      },
      actions,
    });
  }
}

/**
 * Dual-view, two-severity diagnostic engine backing both the global
 * `Capabilities Page` view and contextual `Bot` / `Project` / `Session` views
 * using the single authoritative resolvers from `SkillManager`, `HostAssembly`,
 * and `McpHost` (ADR 0089 §6.4).
 */
export function createPluginDiagnosticsService(
  options: CreatePluginDiagnosticsServiceOptions
) {
  const {
    pluginService,
    builtInPlugins,
    configService,
    mcpHost,
    settings,
    resolveDirectories,
    sessionPluginResolver,
    projects,
    store,
    skillHomeDir,
  } = options;

  return {
    /** Global Capabilities Page view: operator shadowing, health, config, and open circuit breakers. */
    async getGlobalDiagnostics(): Promise<PluginDiagnosticsReport> {
      const items: PluginDiagnosticItem[] = [];
      const userSettings = await settings.getUserSettings();
      const allRecords = pluginService.listAllRecords();
      const recordsById = new Map(
        allRecords.map(({ record }) => [record.installId, record])
      );
      const recordsByCanonical = new Map(
        allRecords.map(({ record }) => [record.canonicalId, record])
      );

      // 1. Operator-scope Skill shadowing & cross-package auto-disambiguation.
      const globalSkillSources: SkillSource[] = [
        new FileSystemSkillSource({
          globalMode: "all",
          scanProject: false,
          disabledGlobalNames: userSettings.disabledGlobalSkills,
          ...(skillHomeDir === undefined ? {} : { homeDir: skillHomeDir }),
        }),
        new BuiltinSkillSource(),
        pluginService.skillSource,
      ];
      const rawSkills = await collectSkills(globalSkillSources, "");
      const skillCatalog = resolveSkillCatalog(rawSkills);
      appendSkillDiagnostics(items, skillCatalog);

      // 2. Operator-scope MCP name conflicts.
      const hostServers = userSettings.mcpServers.map((srv) =>
        toHostRuntimeMcpServer(srv)
      );
      const managedServers = pluginService.getActiveMcpServers();
      const mergedMcp = mergeHostAndManagedMcpServers({
        hostServers,
        managedServers,
      });
      appendMcpConflictDiagnostics(
        items,
        mergedMcp.conflicts,
        "operator",
        recordsByCanonical
      );

      // 3. Global Install Record health (`quarantined` / `broken`) & operator-scope `needs-config`.
      const configDiagnostics: ScopedComponentConfigDiagnostic[] = [];
      for (const { record, snapshot } of allRecords) {
        if (record.status !== "active") {
          appendRecordStatusDiagnostic(items, record, "operator");
          continue;
        }
        if (!record.enabled || snapshot === null) {
          continue;
        }
        const disabled = new Set(record.disabledComponents);
        const runtime = await configService.resolvePluginRuntime({
          canonicalId: record.canonicalId,
          schema: snapshot.manifest.config ?? {},
          mcpServers: snapshot.mcpServers.filter(
            (s) => !disabled.has(`mcp:${s.serverKey}`)
          ),
          hooks: snapshot.hooks,
          disabledHookKeys: disabled,
          pluginRoot: snapshot.rootPath,
        });
        for (const health of runtime.componentHealth) {
          configDiagnostics.push({
            installId: record.installId,
            canonicalId: record.canonicalId,
            scope: "operator",
            scopeId: "operator",
            health,
            urlCircuitBreaker: runtime.urlCircuitBreaker,
          });
        }
      }
      if (builtInPlugins !== undefined) {
        for (const def of builtInPlugins.list()) {
          if (!builtInPlugins.isEnabled(def.canonicalId)) {
            continue;
          }
          const disabled = new Set(
            builtInPlugins.getDisabledComponents(def.canonicalId)
          );
          const serverSpecs = listBuiltInServerConfigSpecs(def, disabled);
          if (serverSpecs.length === 0) {
            continue;
          }
          const builtInRuntime =
            await configService.resolveBuiltInPluginRuntime({
              canonicalId: def.canonicalId,
              schema: def.manifest.config ?? {},
              serverSpecs,
            });
          for (const health of builtInRuntime.componentHealth) {
            configDiagnostics.push({
              installId: `builtin:${def.canonicalId}`,
              canonicalId: def.canonicalId,
              scope: "operator",
              scopeId: "operator",
              health,
              urlCircuitBreaker: builtInRuntime.urlCircuitBreaker,
            });
          }
        }
      }
      appendNeedsConfigDiagnostics(items, configDiagnostics);

      // 4. Open per-fingerprint MCP circuit breakers across all scopes.
      for (const breaker of mcpHost.listOpenCircuitBreakers()) {
        const parsed = parsePluginMcpServerId(breaker.serverId);
        const record = parsed ? recordsById.get(parsed.installId) : undefined;
        const actions: PluginDiagnosticAction[] = [
          {
            kind: "retry-mcp",
            label: `Retry MCP Server "${breaker.name}"`,
            serverId: breaker.serverId,
            configFingerprint: breaker.configFingerprint,
            ...(record === undefined
              ? {}
              : {
                  installId: record.installId,
                  canonicalId: record.canonicalId,
                }),
          },
        ];
        if (record !== undefined) {
          actions.push({
            kind: "open-config",
            label: "Inspect configuration",
            installId: record.installId,
            canonicalId: record.canonicalId,
            ...(parsed === null
              ? {}
              : { componentKey: `mcp:${parsed.serverKey}` }),
          });
          if (record.previousRevision !== null) {
            actions.push({
              kind: "rollback",
              label: "Rollback plugin",
              installId: record.installId,
              canonicalId: record.canonicalId,
            });
          }
        }

        items.push({
          id: `circuit-open:${breaker.serverId}:${breaker.configFingerprint}`,
          severity: "alert",
          code: "circuit-open",
          scope: "operator",
          title: `MCP Server "${breaker.name}" circuit breaker is open`,
          message:
            breaker.error ??
            `MCP Server "${breaker.name}" failed ${breaker.consecutiveFailures} consecutive launches and is temporarily paused for this configuration fingerprint.`,
          ...(record === undefined
            ? {}
            : {
                canonicalId: record.canonicalId,
                installId: record.installId,
              }),
          componentType: "mcp",
          ...(parsed === null
            ? {}
            : { componentKey: `mcp:${parsed.serverKey}` }),
          details: {
            serverId: breaker.serverId,
            runtimeName: breaker.name,
            configFingerprint: breaker.configFingerprint,
            consecutiveFailures: breaker.consecutiveFailures,
          },
          actions,
        });
      }

      return {
        view: "global",
        items,
        summary: summarizeReport(items),
      };
    },

    /** Contextual Bot, Project, or Session view backed by the exact Host Assembly resolvers. */
    async getContextDiagnostics(
      input: ContextDiagnosticsInput
    ): Promise<PluginDiagnosticsReport> {
      let view: "bot" | "project" | "session" = "bot";
      let { botId } = input;
      let { projectId } = input;
      let sessionKind: SessionKind = "main";

      if (input.sessionId !== undefined) {
        const session = await store.getSessionById(input.sessionId);
        if (!session) {
          throw new ApiError("SESSION_NOT_FOUND", {
            data: { sessionId: input.sessionId },
          });
        }
        view = "session";
        ({ botId } = session);
        projectId = session.projectId ?? undefined;
        sessionKind = session.kind;
      } else if (projectId !== undefined) {
        const project = await projects.findById(projectId);
        if (!project) {
          throw new ApiError("PROJECT_NOT_FOUND", {
            data: { projectId },
          });
        }
        view = botId === undefined ? "project" : "bot";
      }

      const effectiveBotId = botId ?? DEFAULT_BOT_ID;
      const [directories, userSettings] = await Promise.all([
        resolveDirectories({
          botId: effectiveBotId,
          ...(projectId === undefined ? {} : { projectId }),
        }),
        settings.getUserSettings(),
      ]);

      const effectiveProjectId = directories.hasProject ? projectId : undefined;
      const resolvedPlugins = await sessionPluginResolver.resolveForSession({
        sessionId: input.sessionId ?? "diagnostics-context",
        botId: directories.bot.id,
        botPlugins: directories.bot.plugins,
        ...(effectiveProjectId === undefined
          ? {}
          : { projectId: effectiveProjectId }),
        sessionKind,
      });

      const items: PluginDiagnosticItem[] = [];
      const allRecords = pluginService.listAllRecords();
      const recordsById = new Map(
        allRecords.map(({ record }) => [record.installId, record])
      );
      const recordsByCanonical = new Map(
        allRecords.map(({ record }) => [record.canonicalId, record])
      );

      // 1. Contextual Skill shadowing & disambiguation.
      const sessionSkillSources: SkillSource[] = [
        ...createSessionSkillSources(directories, {
          disabledGlobalSkills: userSettings.disabledGlobalSkills,
          ...(skillHomeDir === undefined ? {} : { homeDir: skillHomeDir }),
        }),
        resolvedPlugins.skillSource,
      ];
      const rawSkills = await collectSkills(
        sessionSkillSources,
        directories.primaryDir
      );
      const skillCatalog = resolveSkillCatalog(rawSkills);
      appendSkillDiagnostics(items, skillCatalog);

      // 2. Contextual MCP name conflicts.
      const hostServers = resolveEffectiveMcpServers(
        directories.bot.mcp,
        {
          env: directories.bot.env,
          workspaceDir: directories.botWorkspaceDir,
        },
        userSettings.mcpServers
      ).map((srv) => toHostRuntimeMcpServer(srv));
      const mergedMcp = mergeHostAndManagedMcpServers({
        hostServers,
        managedServers: resolvedPlugins.mcpServers,
      });
      const defaultContextScope: CapabilityScope =
        effectiveProjectId !== undefined ? "project" : "bot";
      appendMcpConflictDiagnostics(
        items,
        mergedMcp.conflicts,
        defaultContextScope,
        recordsByCanonical
      );

      // 3. Contextual quarantined / broken records applicable to this scope.
      for (const { record, scope } of resolvedPlugins.unhealthyRecords) {
        appendRecordStatusDiagnostic(items, record, scope);
      }

      // 4. Contextual `needs-config` / `needs-config-blocking` component health.
      appendNeedsConfigDiagnostics(
        items,
        resolvedPlugins.scopedComponentDiagnostics
      );

      // 5. Contextual per-fingerprint `circuit-open` status for effective MCP servers.
      const statuses = await mcpHost.statusesWithAuth(
        mergedMcp.effectiveServers
      );
      for (let i = 0; i < mergedMcp.effectiveServers.length; i += 1) {
        const server = mergedMcp.effectiveServers[i]!;
        const state = statuses[i];
        if (!state || state.status !== "circuit-open") {
          continue;
        }
        const meta = resolveMcpRuntimeMeta(server);
        const parsed = parsePluginMcpServerId(server.id);
        const record = parsed ? recordsById.get(parsed.installId) : undefined;
        const actions: PluginDiagnosticAction[] = [
          {
            kind: "retry-mcp",
            label: `Retry MCP Server "${server.name}"`,
            serverId: server.id,
            configFingerprint: meta.configFingerprint,
            ...(record === undefined
              ? {}
              : {
                  installId: record.installId,
                  canonicalId: record.canonicalId,
                }),
          },
        ];
        if (record !== undefined) {
          actions.push({
            kind: "open-config",
            label: "Configure plugin",
            installId: record.installId,
            canonicalId: record.canonicalId,
            ...(parsed === null
              ? {}
              : { componentKey: `mcp:${parsed.serverKey}` }),
            scope: defaultContextScope,
            scopeId:
              defaultContextScope === "project"
                ? (effectiveProjectId ?? directories.bot.id)
                : directories.bot.id,
          });
          if (record.previousRevision !== null) {
            actions.push({
              kind: "rollback",
              label: "Rollback plugin",
              installId: record.installId,
              canonicalId: record.canonicalId,
            });
          }
        }

        items.push({
          id: `circuit-open:${server.id}:${meta.configFingerprint}`,
          severity: "alert",
          code: "circuit-open",
          scope: defaultContextScope,
          title: `MCP Server "${server.name}" circuit breaker is open`,
          message:
            state.error ??
            `MCP Server "${server.name}" tripped its per-fingerprint circuit breaker in this context.`,
          ...(record === undefined
            ? meta.canonicalId === undefined
              ? {}
              : { canonicalId: meta.canonicalId }
            : {
                canonicalId: record.canonicalId,
                installId: record.installId,
              }),
          componentType: "mcp",
          ...(parsed === null
            ? {}
            : { componentKey: `mcp:${parsed.serverKey}` }),
          details: {
            serverId: server.id,
            runtimeName: server.name,
            configFingerprint: meta.configFingerprint,
          },
          actions,
        });
      }

      return {
        view,
        context: {
          ...(input.sessionId === undefined
            ? {}
            : { sessionId: input.sessionId }),
          botId: directories.bot.id,
          ...(effectiveProjectId === undefined
            ? {}
            : { projectId: effectiveProjectId }),
        },
        trustState: resolvedPlugins.trustEvaluation.trustState,
        items,
        summary: summarizeReport(items),
      };
    },
  };
}

export type PluginDiagnosticsService = ReturnType<
  typeof createPluginDiagnosticsService
>;
