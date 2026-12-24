import { createHash, randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";

import type { McpServerConfig } from "@workspace/agent";
import { isValidMcpServerName } from "@workspace/agent/mcp";
import { DEFAULT_HOST_VERSION } from "@workspace/shared/plugin";
import type {
  InstallRecord,
  ManifestWarning,
  PluginHooksSpec,
  PluginManifest,
} from "@workspace/shared/plugin";

import type { DataPaths } from "../config";
import { ApiError } from "../errors";
import type { McpHost } from "../mcp/host";
import type { InstallRecordRepository } from "./install-record.repository";
import { createLocalLinkWatcher } from "./local-link-watcher";
import { loadPluginDirectory } from "./manifest-loader";
import type {
  LoadedPluginMcpServer,
  LoadedPluginSkill,
  PluginComponentDiagnostic,
  PluginLoadFailureCode,
} from "./manifest-loader";
import { PluginSkillSource } from "./plugin-skill-source";
import type { PluginSkillEntry } from "./plugin-skill-source";

/** Loaded runtime snapshot for one healthy Install Record. */
export interface LoadedPluginSnapshot {
  readonly rootPath: string;
  readonly manifest: PluginManifest;
  readonly skills: readonly LoadedPluginSkill[];
  readonly mcpServers: readonly LoadedPluginMcpServer[];
  readonly hooks: PluginHooksSpec;
  readonly warnings: readonly ManifestWarning[];
  readonly componentDiagnostics: readonly PluginComponentDiagnostic[];
}

/** Combined ledger record and loaded runtime summary returned by the API. */
export interface PluginOverviewItem {
  readonly record: InstallRecord;
  readonly dataDir: string;
  readonly manifest: PluginManifest | null;
  readonly skills: readonly {
    readonly name: string;
    readonly description: string;
    readonly location: string;
  }[];
  readonly mcpServers: readonly {
    readonly serverKey: string;
    readonly runtimeName: string;
    readonly exposure: "deferred";
    readonly recommendedExposure?: "direct";
    readonly transportType: "stdio" | "http" | "sse";
  }[];
  readonly hookCount: number;
  readonly warnings: readonly ManifestWarning[];
  readonly componentDiagnostics: readonly PluginComponentDiagnostic[];
}

export interface CreatePluginServiceOptions {
  readonly repo: InstallRecordRepository;
  readonly paths: DataPaths;
  readonly mcpHost: Pick<McpHost, "reconcile">;
  readonly currentHostVersion?: string;
  readonly watchDebounceMs?: number;
}

function slugifySegment(raw: string): string {
  return raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, "-")
    .replaceAll(/--+/g, "-")
    .replaceAll(/^-+|-+$/g, "");
}

/**
 * Derive a compliant MCP server tool prefix matching `isValidMcpServerName`
 * (`<= 32` chars, `[a-z0-9_-]`, no `__`, no trailing `_`).
 */
export function buildPluginMcpServerName(input: {
  readonly canonicalId: string;
  readonly pluginName: string;
  readonly serverKey: string;
  readonly serverCount: number;
}): string {
  const pluginSlug = slugifySegment(input.pluginName) || "plugin";
  const serverSlug = slugifySegment(input.serverKey) || "mcp";
  const base =
    input.serverCount === 1 && input.serverKey === input.pluginName
      ? pluginSlug
      : `${pluginSlug}-${serverSlug}`;

  if (base.length <= 32 && isValidMcpServerName(base)) {
    return base;
  }

  const hash = createHash("sha256")
    .update(`${input.canonicalId}:${input.serverKey}`)
    .digest("hex")
    .slice(0, 4);
  const prefix = base.slice(0, 27).replaceAll(/[-_]+$/g, "") || "plugin";
  return `${prefix}-${hash}`;
}

function mapLoadFailureToApiError(
  code: PluginLoadFailureCode,
  message: string,
  targetPath: string
): ApiError {
  switch (code) {
    case "DIRECTORY_NOT_FOUND": {
      return new ApiError("PLUGIN_DIRECTORY_NOT_FOUND", {
        message,
        data: { path: targetPath },
      });
    }
    case "PATH_CONTAINMENT_VIOLATION": {
      return new ApiError("PLUGIN_PATH_CONTAINMENT_VIOLATION", {
        message,
        data: { path: targetPath, reason: message },
      });
    }
    case "UNSUPPORTED_MANIFEST_VERSION":
    case "UNSUPPORTED_SCHEMA_VERSION":
    case "HOST_VERSION_TOO_LOW": {
      return new ApiError("PLUGIN_UNSUPPORTED_VERSION", {
        message,
        data: { code, reason: message },
      });
    }
    case "NO_PHASE1_CAPABILITIES": {
      return new ApiError("PLUGIN_NO_PHASE1_CAPABILITIES", {
        message,
        data: { path: targetPath, reason: message },
      });
    }
    case "MANIFEST_NOT_FOUND":
    case "MANIFEST_SYNTAX_ERROR":
    case "MANIFEST_VALIDATION_FAILED": {
      return new ApiError("PLUGIN_MANIFEST_INVALID", {
        message,
        data: { code, reason: message },
      });
    }
    default: {
      const unreachable: never = code;
      return new ApiError("PLUGIN_MANIFEST_INVALID", {
        message,
        data: { code: String(unreachable), reason: message },
      });
    }
  }
}

function countHooks(hooks: PluginHooksSpec): number {
  return Object.values(hooks).reduce(
    (sum, handlers) => sum + (handlers?.length ?? 0),
    0
  );
}

/**
 * Host service owning Plugin Install Records, immutable/local-link loading,
 * debounced hot reload, and MCP Host reconciliation.
 */
export function createPluginService(options: CreatePluginServiceOptions) {
  const { repo, paths, mcpHost } = options;
  const currentHostVersion = options.currentHostVersion ?? DEFAULT_HOST_VERSION;

  const recordsById = new Map<string, InstallRecord>();
  const snapshotsById = new Map<string, LoadedPluginSnapshot>();
  let activeMcpSnapshot: McpServerConfig[] = [];
  let mutationQueue: Promise<void> = Promise.resolve();

  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const next = mutationQueue.then(work, work);
    mutationQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  };

  const resolveRecordDir = (record: InstallRecord): string => {
    if (record.installMode === "local-link") {
      return record.localPath ?? "";
    }
    return paths.getPluginRevisionDir(record.installId, record.activeRevision);
  };

  const computeActiveMcpServers = (): McpServerConfig[] => {
    const servers: McpServerConfig[] = [];
    const seenNames = new Set<string>();

    for (const record of recordsById.values()) {
      if (!record.enabled || record.status !== "active") {
        continue;
      }
      const snapshot = snapshotsById.get(record.installId);
      if (!snapshot) {
        continue;
      }
      const disabled = new Set(record.disabledComponents);
      for (const spec of snapshot.mcpServers) {
        if (disabled.has(`mcp:${spec.serverKey}`)) {
          continue;
        }
        let name = buildPluginMcpServerName({
          canonicalId: record.canonicalId,
          pluginName: snapshot.manifest.name,
          serverKey: spec.serverKey,
          serverCount: snapshot.mcpServers.length,
        });
        if (seenNames.has(name)) {
          const suffix = createHash("sha256")
            .update(`${record.installId}:${spec.serverKey}`)
            .digest("hex")
            .slice(0, 4);
          const trimmed =
            name.slice(0, 27).replaceAll(/[-_]+$/g, "") || "plugin";
          name = `${trimmed}-${suffix}`;
        }
        seenNames.add(name);

        servers.push({
          id: `plugin:${record.installId}:${spec.serverKey}`,
          name,
          enabled: true,
          autoApprove: false,
          exposure: "deferred",
          transport: spec.transport,
        });
      }
    }

    return servers;
  };

  const reconcileMcp = async (): Promise<void> => {
    const previous = activeMcpSnapshot;
    const next = computeActiveMcpServers();
    activeMcpSnapshot = next;
    await mcpHost.reconcile(previous, next);
  };

  const toOverview = (record: InstallRecord): PluginOverviewItem => {
    const snapshot = snapshotsById.get(record.installId) ?? null;
    return {
      record,
      dataDir: paths.getPluginDataDir(record.installId),
      manifest: snapshot?.manifest ?? null,
      skills: (snapshot?.skills ?? []).map((skill) => ({
        name: skill.name,
        description: skill.description,
        location: skill.location,
      })),
      mcpServers: (snapshot?.mcpServers ?? []).map((server) => ({
        serverKey: server.serverKey,
        runtimeName: buildPluginMcpServerName({
          canonicalId: record.canonicalId,
          pluginName: snapshot?.manifest.name ?? record.canonicalId,
          serverKey: server.serverKey,
          serverCount: snapshot?.mcpServers.length ?? 1,
        }),
        exposure: server.exposure,
        ...(server.recommendedExposure === undefined
          ? {}
          : { recommendedExposure: server.recommendedExposure }),
        transportType: server.transport.type,
      })),
      hookCount: snapshot ? countHooks(snapshot.hooks) : 0,
      warnings: snapshot?.warnings ?? [],
      componentDiagnostics: snapshot?.componentDiagnostics ?? [],
    };
  };

  const reloadOneLocked = async (
    installId: string
  ): Promise<PluginOverviewItem | null> => {
    const existing = await repo.findById(installId);
    if (!existing) {
      recordsById.delete(installId);
      snapshotsById.delete(installId);
      await reconcileMcp();
      return null;
    }

    const dirPath = resolveRecordDir(existing);
    const dataDir = paths.ensurePluginDataDir(existing.installId);
    const loaded = loadPluginDirectory(dirPath, {
      pluginDataDir: dataDir,
      currentHostVersion,
      allowStandaloneSkill: existing.installMode === "local-link",
    });

    if (!loaded.ok) {
      snapshotsById.delete(existing.installId);
      const updated =
        (await repo.update(existing.installId, {
          status: "broken",
          errorSummary: loaded.message,
        })) ?? existing;
      recordsById.set(updated.installId, updated);
      await reconcileMcp();
      return toOverview(updated);
    }

    const nextSnapshot: LoadedPluginSnapshot = {
      rootPath: loaded.rootPath,
      manifest: loaded.manifest,
      skills: loaded.skills,
      mcpServers: loaded.mcpServers,
      hooks: loaded.hooks,
      warnings: loaded.warnings,
      componentDiagnostics: loaded.componentDiagnostics,
    };
    snapshotsById.set(existing.installId, nextSnapshot);

    const updated =
      (await repo.update(existing.installId, {
        kind: loaded.kind,
        format: loaded.format,
        pin: { ...existing.pin, version: loaded.manifest.version },
        status: "active",
        errorSummary: null,
      })) ?? existing;
    recordsById.set(updated.installId, updated);
    await reconcileMcp();
    return toOverview(updated);
  };

  const watcher = createLocalLinkWatcher({
    ...(options.watchDebounceMs === undefined
      ? {}
      : { debounceMs: options.watchDebounceMs }),
    onChange: async (installId) => {
      await serialize(async () => {
        await reloadOneLocked(installId);
      });
    },
  });

  const getActiveSkillEntries = (): PluginSkillEntry[] => {
    const entries: PluginSkillEntry[] = [];
    for (const record of recordsById.values()) {
      if (!record.enabled || record.status !== "active") {
        continue;
      }
      const snapshot = snapshotsById.get(record.installId);
      if (!snapshot) {
        continue;
      }
      const disabled = new Set(record.disabledComponents);
      for (const skill of snapshot.skills) {
        if (disabled.has(`skill:${skill.name}`)) {
          continue;
        }
        entries.push({
          installId: record.installId,
          canonicalId: record.canonicalId,
          skill,
        });
      }
    }
    return entries;
  };

  const skillSource = new PluginSkillSource(getActiveSkillEntries);

  return {
    skillSource,

    async start(): Promise<void> {
      await serialize(async () => {
        const all = await repo.listAll();
        recordsById.clear();
        snapshotsById.clear();

        for (const record of all) {
          recordsById.set(record.installId, record);
          await reloadOneLocked(record.installId);
          if (record.installMode === "local-link" && record.localPath) {
            watcher.watchDirectory(record.installId, record.localPath);
          }
        }
      });
    },

    async stop(): Promise<void> {
      watcher.close();
      await mutationQueue;
    },

    async list(): Promise<PluginOverviewItem[]> {
      const records = await repo.listAll();
      return records.map((record) => {
        recordsById.set(record.installId, record);
        return toOverview(record);
      });
    },

    async get(installId: string): Promise<PluginOverviewItem> {
      const record = await repo.findById(installId);
      if (!record) {
        throw new ApiError("PLUGIN_NOT_FOUND", { data: { installId } });
      }
      recordsById.set(record.installId, record);
      return toOverview(record);
    },

    async linkLocal(input: {
      readonly path: string;
      readonly canonicalId?: string;
    }): Promise<PluginOverviewItem> {
      return await serialize(async () => {
        const resolvedInputPath = path.resolve(input.path);
        const installId = randomUUID();
        const pluginDataDir = paths.getPluginDataDir(installId);

        const loaded = loadPluginDirectory(resolvedInputPath, {
          pluginDataDir,
          currentHostVersion,
          allowStandaloneSkill: true,
        });
        if (!loaded.ok) {
          throw mapLoadFailureToApiError(
            loaded.code,
            loaded.message,
            resolvedInputPath
          );
        }

        const existingByPath = await repo.findByLocalPath(loaded.rootPath);
        if (existingByPath) {
          throw new ApiError("PLUGIN_ALREADY_INSTALLED", {
            data: { canonicalId: existingByPath.canonicalId },
          });
        }

        const canonicalId =
          input.canonicalId?.trim() || `local/${loaded.manifest.name}`;
        const existingByCanonical = await repo.findByCanonicalId(canonicalId);
        if (existingByCanonical) {
          throw new ApiError("PLUGIN_ALREADY_INSTALLED", {
            data: { canonicalId },
          });
        }

        paths.ensurePluginDataDir(installId);

        const record = await repo.create({
          installId,
          canonicalId,
          kind: loaded.kind,
          format: loaded.format,
          source: { kind: "local", locator: loaded.rootPath },
          pin: { version: loaded.manifest.version },
          activeRevision: "local",
          previousRevision: null,
          installMode: "local-link",
          localPath: loaded.rootPath,
          runtimeName: null,
          enabled: true,
          defaultForAllBots: true,
          disabledComponents: [],
          installedBy: "operator",
          dependents: [],
          status: "active",
          errorSummary: null,
        });

        recordsById.set(record.installId, record);
        snapshotsById.set(record.installId, {
          rootPath: loaded.rootPath,
          manifest: loaded.manifest,
          skills: loaded.skills,
          mcpServers: loaded.mcpServers,
          hooks: loaded.hooks,
          warnings: loaded.warnings,
          componentDiagnostics: loaded.componentDiagnostics,
        });

        watcher.watchDirectory(record.installId, loaded.rootPath);
        await reconcileMcp();
        return toOverview(record);
      });
    },

    async reload(installId: string): Promise<PluginOverviewItem> {
      return await serialize(async () => {
        const result = await reloadOneLocked(installId);
        if (!result) {
          throw new ApiError("PLUGIN_NOT_FOUND", { data: { installId } });
        }
        return result;
      });
    },

    async reloadAll(): Promise<PluginOverviewItem[]> {
      return await serialize(async () => {
        const all = await repo.listAll();
        const items: PluginOverviewItem[] = [];
        for (const record of all) {
          const item = await reloadOneLocked(record.installId);
          if (item) {
            items.push(item);
          }
        }
        return items;
      });
    },

    async setEnabled(
      installId: string,
      enabled: boolean
    ): Promise<PluginOverviewItem> {
      return await serialize(async () => {
        const updated = await repo.update(installId, { enabled });
        if (!updated) {
          throw new ApiError("PLUGIN_NOT_FOUND", { data: { installId } });
        }
        recordsById.set(updated.installId, updated);
        await reconcileMcp();
        return toOverview(updated);
      });
    },

    async uninstall(
      installId: string,
      uninstallOptions: { readonly deleteData?: boolean } = {}
    ): Promise<{ readonly installId: string; readonly deleted: boolean }> {
      return await serialize(async () => {
        const existing = await repo.findById(installId);
        if (!existing) {
          throw new ApiError("PLUGIN_NOT_FOUND", { data: { installId } });
        }
        watcher.unwatch(installId);
        await repo.delete(installId);
        recordsById.delete(installId);
        snapshotsById.delete(installId);
        await reconcileMcp();

        if (uninstallOptions.deleteData) {
          const dataDir = paths.getPluginDataDir(installId);
          if (existsSync(dataDir)) {
            rmSync(dataDir, { recursive: true, force: true });
          }
        }
        return { installId, deleted: true };
      });
    },

    getActiveMcpServers(): readonly McpServerConfig[] {
      return activeMcpSnapshot;
    },

    getActiveReadOnlyDirs(): string[] {
      const dirs: string[] = [];
      for (const record of recordsById.values()) {
        if (!record.enabled || record.status !== "active") {
          continue;
        }
        const snapshot = snapshotsById.get(record.installId);
        if (snapshot && existsSync(snapshot.rootPath)) {
          dirs.push(snapshot.rootPath);
        }
      }
      return dirs;
    },

    getActiveHooks(): readonly {
      readonly installId: string;
      readonly canonicalId: string;
      readonly hooks: PluginHooksSpec;
    }[] {
      const result: {
        readonly installId: string;
        readonly canonicalId: string;
        readonly hooks: PluginHooksSpec;
      }[] = [];
      for (const record of recordsById.values()) {
        if (!record.enabled || record.status !== "active") {
          continue;
        }
        const snapshot = snapshotsById.get(record.installId);
        if (!snapshot || countHooks(snapshot.hooks) === 0) {
          continue;
        }
        result.push({
          installId: record.installId,
          canonicalId: record.canonicalId,
          hooks: snapshot.hooks,
        });
      }
      return result;
    },
  };
}

export type PluginService = ReturnType<typeof createPluginService>;
