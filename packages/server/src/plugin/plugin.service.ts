import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";

import { OPERATOR_CREDENTIAL_SCOPE } from "@workspace/agent";
import type { RuntimeMcpServer } from "@workspace/agent";
import { isValidMcpServerName } from "@workspace/agent/mcp";
import {
  countPluginHooks,
  DEFAULT_HOST_VERSION,
  isFailClosedPluginHook,
} from "@workspace/shared/plugin";
import type {
  InstallRecord,
  ManifestWarning,
  PluginHookEvent,
  PluginHooksSpec,
  PluginManifest,
} from "@workspace/shared/plugin";

import type { DataPaths } from "../config";
import { ApiError } from "../errors";
import type { McpHost } from "../mcp/host";
import type { PluginConfigService } from "./config/plugin-config.service";
import { extractHookScriptPath, stableHookKey } from "./hook-key";
import type { InstallRecordRepository } from "./install-record.repository";
import { createLocalLinkWatcher } from "./local-link-watcher";
import { loadPluginDirectory } from "./manifest-loader";
import type {
  LoadedPluginMcpServer,
  LoadedPluginSkill,
  PluginComponentDiagnostic,
  PluginLoadFailureCode,
  PluginWatchPaths,
} from "./manifest-loader";
import { buildManagedRuntimeMcpServer } from "./mcp-runtime";
import { pluginMcpServerId } from "./mcp-server-id";
import { PluginSkillSource } from "./plugin-skill-source";
import type { PluginSkillEntry } from "./plugin-skill-source";
import { verifyDirectoryIntegrity } from "./registry/integrity";
import type { PluginRevisionLeaseRegistry } from "./revision-lease";

/** Loaded runtime snapshot for one healthy Install Record. */
export interface LoadedPluginSnapshot {
  readonly rootPath: string;
  readonly dataDir: string;
  readonly manifest: PluginManifest;
  readonly skills: readonly LoadedPluginSkill[];
  readonly mcpServers: readonly LoadedPluginMcpServer[];
  readonly hooks: PluginHooksSpec;
  readonly warnings: readonly ManifestWarning[];
  readonly componentDiagnostics: readonly PluginComponentDiagnostic[];
  readonly watchPaths: PluginWatchPaths;
}

/** Combined ledger record and loaded runtime summary returned by the API. */
export interface PluginOverviewItem {
  readonly record: InstallRecord;
  readonly dataDir: string;
  readonly manifest: PluginManifest | null;
  readonly skills: readonly {
    readonly name: string;
    readonly componentKey: string;
    readonly disabled: boolean;
    readonly description: string;
    readonly location: string;
  }[];
  readonly mcpServers: readonly {
    readonly serverId: string;
    readonly serverKey: string;
    readonly componentKey: string;
    readonly disabled: boolean;
    readonly runtimeName: string;
    readonly exposure: "deferred" | "direct";
    readonly recommendedExposure?: "direct";
    readonly transportType: "stdio" | "http" | "sse";
  }[];
  readonly hooks: readonly {
    readonly event: PluginHookEvent;
    readonly hookKey: string;
    readonly id?: string;
    readonly command: string;
    readonly scriptPath: string;
    readonly onError: "continue" | "deny";
    readonly isFailClosedGuard: boolean;
    readonly disabled: boolean;
  }[];
  readonly hookCount: number;
  readonly warnings: readonly ManifestWarning[];
  readonly componentDiagnostics: readonly PluginComponentDiagnostic[];
}

/** Result returned by explicit `managed-copy` integrity verification. */
export interface PluginIntegrityVerificationResult {
  readonly installId: string;
  readonly canonicalId: string;
  readonly status: InstallRecord["status"];
  readonly intact: boolean;
  readonly expected?: string;
  readonly actual?: string;
  readonly error?: string;
}

export interface CreatePluginServiceOptions {
  readonly repo: InstallRecordRepository;
  readonly paths: DataPaths;
  readonly revisionLeases?: PluginRevisionLeaseRegistry;
  readonly mcpHost: Pick<McpHost, "reconcile" | "forgetPlugin"> &
    Partial<Pick<McpHost, "resetPluginBreakers">>;
  readonly configService?: PluginConfigService;
  readonly listDirectExposureMcpIds?: () =>
    | Promise<readonly string[]>
    | readonly string[];
  readonly onRecordsEvicted?: (
    evicted: readonly {
      readonly installId: string;
      readonly canonicalId: string;
    }[]
  ) => Promise<void> | void;
  readonly currentHostVersion?: string;
}

function slugifySegment(raw: string): string {
  return raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, "-")
    .replaceAll(/--+/g, "-")
    .replaceAll(/^-+|-+$/g, "");
}

/** Derive a deterministic 4-hex suffixed MCP server name guaranteed to satisfy `isValidMcpServerName`. */
export function suffixMcpServerName(base: string, hashSeed: string): string {
  const hash = createHash("sha256").update(hashSeed).digest("hex").slice(0, 4);
  const sanitized = slugifySegment(base) || "plugin";
  const prefix = sanitized.slice(0, 27).replaceAll(/[-_]+$/g, "") || "plugin";
  return `${prefix}-${hash}`;
}

/** Suggest a conflict-free standalone `registry` MCP `runtimeName` outside `takenNames`. */
export function suggestFreeMcpRuntimeName(
  preferredName: string,
  takenNames: ReadonlySet<string>,
  hashSeed: string
): string {
  const cleanPreferred = slugifySegment(preferredName) || "mcp";
  if (
    cleanPreferred.length <= 32 &&
    isValidMcpServerName(cleanPreferred) &&
    !takenNames.has(cleanPreferred)
  ) {
    return cleanPreferred;
  }
  const prefixed = cleanPreferred.startsWith("mcp-")
    ? cleanPreferred
    : `mcp-${cleanPreferred}`;
  if (
    prefixed.length <= 32 &&
    isValidMcpServerName(prefixed) &&
    !takenNames.has(prefixed)
  ) {
    return prefixed;
  }
  const candidate = suffixMcpServerName(prefixed, hashSeed);
  if (!takenNames.has(candidate)) {
    return candidate;
  }
  return suffixMcpServerName(prefixed, `${hashSeed}:${takenNames.size}`);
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

  return suffixMcpServerName(base, `${input.canonicalId}:${input.serverKey}`);
}

/**
 * Resolve the authoritative runtime name for one Plugin or standalone MCP Server.
 *
 * Custom `runtimeName` applies only to standalone `mcp-server` Install Records.
 */
export function resolvePluginMcpRuntimeName(input: {
  readonly kind: InstallRecord["kind"];
  readonly canonicalId: string;
  readonly pluginName: string;
  readonly serverKey: string;
  readonly serverCount: number;
  readonly runtimeName?: string | null;
}): string {
  if (
    input.kind === "mcp-server" &&
    input.runtimeName !== undefined &&
    input.runtimeName !== null &&
    isValidMcpServerName(input.runtimeName)
  ) {
    return input.runtimeName;
  }
  return buildPluginMcpServerName({
    canonicalId: input.canonicalId,
    pluginName: input.pluginName,
    serverKey: input.serverKey,
    serverCount: input.serverCount,
  });
}

/** Map a `loadPluginDirectory` failure code to its authoritative `ApiError`. */
export function mapLoadFailureToApiError(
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
    case "MANIFEST_VALIDATION_FAILED":
    case "FILESYSTEM_ERROR": {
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

function checkManagedRevisionIntegrity(
  record: InstallRecord,
  dirPath: string
):
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly expected?: string;
      readonly actual?: string;
      readonly reason: string;
    } {
  if (record.installMode !== "managed-copy") {
    return { ok: true };
  }
  const expected = record.pin.integrity?.trim();
  if (!existsSync(dirPath)) {
    return {
      ok: false,
      ...(expected === undefined ? {} : { expected }),
      actual: "missing",
      reason: `Managed revision directory "${record.activeRevision}" is missing on disk.`,
    };
  }
  if (!expected) {
    return {
      ok: false,
      actual: "missing-pin-integrity",
      reason: `Managed Install Record "${record.canonicalId}" is missing a pinned integrity digest.`,
    };
  }
  try {
    verifyDirectoryIntegrity(record.canonicalId, dirPath, expected);
    return { ok: true };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.code === "PLUGIN_INTEGRITY_MISMATCH"
    ) {
      const data = error.data as
        | { expected?: string; actual?: string }
        | undefined;
      return {
        ok: false,
        ...(data?.expected === undefined
          ? { expected }
          : { expected: data.expected }),
        ...(data?.actual === undefined ? {} : { actual: data.actual }),
        reason: `Integrity mismatch for "${record.canonicalId}" (expected ${data?.expected ?? expected}, got ${data?.actual ?? "unknown"}).`,
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      expected,
      actual: "error",
      reason: `Integrity verification failed for "${record.canonicalId}": ${message}`,
    };
  }
}

/**
 * Host service owning Install Records, immutable/local-link loading,
 * debounced hot reload, and MCP Host reconciliation.
 */
export function createPluginService(options: CreatePluginServiceOptions) {
  const {
    repo,
    paths,
    mcpHost,
    configService,
    listDirectExposureMcpIds,
    revisionLeases,
    onRecordsEvicted,
  } = options;
  const currentHostVersion = options.currentHostVersion ?? DEFAULT_HOST_VERSION;

  const recordsById = new Map<string, InstallRecord>();
  const snapshotsById = new Map<string, LoadedPluginSnapshot>();
  const watchPathsById = new Map<string, PluginWatchPaths>();
  /** Last known MCP server configs per installId so broken/disabled/quarantined plugins close connections without wiping stored OAuth tokens. */
  const lastKnownMcpByInstallId = new Map<string, RuntimeMcpServer[]>();
  /** Revisions that passed the first-local-subprocess-launch integrity gate in this process. */
  const launchVerifiedRevisions = new Set<string>();
  const transitioning = new Set<string>();
  let resolvedMcpNamesById = new Map<string, string>();
  let directExposureMcpIdSet = new Set<string>();
  let reconcileMcpSnapshot: RuntimeMcpServer[] = [];
  let activeMcpSnapshot: RuntimeMcpServer[] = [];
  let mutationQueue: Promise<void> = Promise.resolve();

  const clearLaunchVerification = (installId: string): void => {
    const prefix = `${installId}\0`;
    for (const key of launchVerifiedRevisions) {
      if (key.startsWith(prefix)) {
        launchVerifiedRevisions.delete(key);
      }
    }
  };

  const quarantineRecordLocked = async (
    record: InstallRecord,
    reason: string,
    checkedIntegrity?: string
  ): Promise<InstallRecord> => {
    let target = record;
    if (checkedIntegrity !== undefined) {
      const current = await repo.findById(record.installId);
      if (current === null) {
        return record;
      }
      if (current.pin.integrity !== checkedIntegrity) {
        if (current.status === "active") {
          await restoreReplacementLocked(current);
        }
        return current;
      }
      if (current.status === "active") {
        const currentDir = resolveRecordDir(current);
        if (
          currentDir !== null &&
          checkManagedRevisionIntegrity(current, currentDir).ok
        ) {
          return current;
        }
      }
      target = current;
    }
    snapshotsById.delete(target.installId);
    clearLaunchVerification(target.installId);
    const updated = (await repo.update(target.installId, {
      status: "quarantined",
      errorSummary: reason,
    })) ?? {
      ...target,
      status: "quarantined" as const,
      errorSummary: reason,
    };
    recordsById.set(updated.installId, updated);
    await reconcileMcp();
    return updated;
  };

  const restoreReplacementLocked = async (
    latest: InstallRecord
  ): Promise<boolean> => {
    if (latest.status !== "active" || latest.installMode !== "managed-copy") {
      return false;
    }
    const dirPath = resolveRecordDir(latest);
    if (
      dirPath === null ||
      !checkManagedRevisionIntegrity(latest, dirPath).ok
    ) {
      return false;
    }
    recordsById.set(latest.installId, latest);
    const snapshot = snapshotsById.get(latest.installId);
    if (
      latest.enabled &&
      latest.status === "active" &&
      !transitioning.has(latest.installId) &&
      snapshot?.rootPath !== resolveRecordDir(latest)
    ) {
      await reloadOneLocked(latest.installId, true);
    } else {
      await reconcileMcp();
    }
    return true;
  };

  const loadLatestRevision = async (
    installId: string,
    knownRevision: string
  ): Promise<InstallRecord | null> => {
    const latest = await repo.findById(installId);
    if (latest !== null && latest.activeRevision !== knownRevision) {
      const dirPath = resolveRecordDir(latest);
      if (
        latest.status === "active" &&
        dirPath !== null &&
        checkManagedRevisionIntegrity(latest, dirPath).ok
      ) {
        const original = recordsById.get(installId);
        await reloadOneLocked(installId, true, async () => {
          if (original === undefined) {
            return;
          }
          if (original.status === "active" && original.errorSummary === null) {
            await repo.update(installId, {
              status: original.status,
              errorSummary: original.errorSummary,
            });
          }
        });
      }
    }
    return (await repo.findById(installId)) ?? latest;
  };

  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const next = mutationQueue.then(work, work);
    mutationQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  };

  const resolveRecordDir = (record: InstallRecord): string | null => {
    if (record.installMode === "local-link") {
      return record.localPath;
    }
    return paths.getPluginRevisionDir(record.installId, record.activeRevision);
  };

  const activeSnapshots = (): {
    readonly record: InstallRecord;
    readonly snapshot: LoadedPluginSnapshot;
  }[] => {
    const active: {
      readonly record: InstallRecord;
      readonly snapshot: LoadedPluginSnapshot;
    }[] = [];
    for (const record of recordsById.values()) {
      if (!record.enabled || record.status !== "active") {
        continue;
      }
      const snapshot = snapshotsById.get(record.installId);
      if (snapshot) {
        active.push({ record, snapshot });
      }
    }
    return active;
  };

  /**
   * Recompute authoritative MCP server runtime names and reconciliation snapshots.
   *
   * - Active, enabled servers enter both `activeMcpSnapshot` and `reconcileMcpSnapshot` (`enabled: true`).
   * - Disabled or broken plugins emit their last-known servers with `enabled: false` in `reconcileMcpSnapshot`
   *   so `McpHost.reconcile` closes connections while preserving stored OAuth credentials.
   * - Uninstalled plugins are omitted so `McpHost.reconcile` cleans up both connections and credentials.
   */
  const rebuildMcpSnapshots = async (): Promise<{
    readonly active: RuntimeMcpServer[];
    readonly reconcile: RuntimeMcpServer[];
    readonly namesById: Map<string, string>;
  }> => {
    const active: RuntimeMcpServer[] = [];
    const reconcile: RuntimeMcpServer[] = [];
    const namesById = new Map<string, string>();
    const directIds = new Set(await listDirectExposureMcpIds?.());
    directExposureMcpIdSet = directIds;

    for (const record of recordsById.values()) {
      const snapshot = snapshotsById.get(record.installId);
      if (snapshot) {
        const disabled = new Set(record.disabledComponents);
        const pluginConfigs: RuntimeMcpServer[] = [];
        const resolvedByKey = new Map<
          string,
          LoadedPluginMcpServer | undefined
        >();
        let effectiveFingerprint: string | undefined;

        if (configService !== undefined && snapshot.mcpServers.length > 0) {
          const runtime = await configService.resolvePluginRuntime({
            canonicalId: record.canonicalId,
            schema: snapshot.manifest.config ?? {},
            mcpServers: snapshot.mcpServers,
            hooks: snapshot.hooks,
          });
          effectiveFingerprint = runtime.effectiveConfigFingerprint;
          for (const ready of runtime.readyMcpServers) {
            resolvedByKey.set(ready.serverKey, ready);
          }
        }

        for (const rawSpec of snapshot.mcpServers) {
          const id = pluginMcpServerId(record.installId, rawSpec.serverKey);
          const name = resolvePluginMcpRuntimeName({
            kind: record.kind,
            canonicalId: record.canonicalId,
            pluginName: snapshot.manifest.name,
            serverKey: rawSpec.serverKey,
            serverCount: snapshot.mcpServers.length,
            runtimeName: record.runtimeName,
          });
          namesById.set(id, name);

          const resolvedSpec =
            configService === undefined
              ? rawSpec
              : resolvedByKey.get(rawSpec.serverKey);
          const effectiveSpec = resolvedSpec ?? rawSpec;
          const isEnabled =
            record.enabled &&
            record.status === "active" &&
            !disabled.has(`mcp:${rawSpec.serverKey}`) &&
            resolvedSpec !== undefined;
          const config = buildManagedRuntimeMcpServer({
            serverOwnerId: record.installId,
            canonicalId: record.canonicalId,
            serverKey: rawSpec.serverKey,
            name,
            recordKind: record.kind,
            isRepoLocal: false,
            enabled: isEnabled,
            exposure: directIds.has(id) ? "direct" : "deferred",
            ...(effectiveSpec.auth === undefined
              ? {}
              : { auth: effectiveSpec.auth }),
            transport: effectiveSpec.transport,
            credentialScope: OPERATOR_CREDENTIAL_SCOPE,
            ...(effectiveFingerprint === undefined
              ? {}
              : { effectiveConfigFingerprint: effectiveFingerprint }),
          });
          pluginConfigs.push(config);
          reconcile.push(config);
          if (isEnabled) {
            active.push(config);
          }
        }

        lastKnownMcpByInstallId.set(record.installId, pluginConfigs);
        continue;
      }

      // Broken record: keep last-known MCP configs with `enabled: false` so
      // McpHost closes live connections without wiping stored OAuth tokens.
      const previousKnown = lastKnownMcpByInstallId.get(record.installId);
      if (previousKnown) {
        for (const known of previousKnown) {
          reconcile.push({ ...known, enabled: false });
        }
      }
    }

    return { active, reconcile, namesById };
  };

  const reconcileMcp = async (): Promise<void> => {
    const previous = reconcileMcpSnapshot;
    const next = await rebuildMcpSnapshots();
    activeMcpSnapshot = next.active;
    reconcileMcpSnapshot = next.reconcile;
    resolvedMcpNamesById = next.namesById;
    await mcpHost.reconcile(previous, next.reconcile);
  };

  const toOverview = (record: InstallRecord): PluginOverviewItem => {
    const snapshot = snapshotsById.get(record.installId) ?? null;
    const disabled = new Set(record.disabledComponents);
    const hooks: PluginOverviewItem["hooks"][number][] = [];
    if (snapshot) {
      for (const [eventName, handlers] of Object.entries(snapshot.hooks)) {
        if (!handlers) {
          continue;
        }
        const event = eventName as PluginHookEvent;
        for (const handler of handlers) {
          const hookKey = stableHookKey(event, handler, snapshot.rootPath);
          hooks.push({
            event,
            hookKey,
            ...(handler.id === undefined ? {} : { id: handler.id }),
            command: handler.command,
            scriptPath: extractHookScriptPath(handler, snapshot.rootPath),
            onError: handler.onError ?? "continue",
            isFailClosedGuard: isFailClosedPluginHook(event, handler),
            disabled: disabled.has(hookKey),
          });
        }
      }
    }
    return {
      record,
      dataDir: paths.getPluginDataDir(record.installId),
      manifest: snapshot?.manifest ?? null,
      skills: (snapshot?.skills ?? []).map((skill) => {
        const componentKey = `skill:${skill.name}`;
        return {
          name: skill.name,
          componentKey,
          disabled: disabled.has(componentKey),
          description: skill.description,
          location: skill.location,
        };
      }),
      mcpServers: (snapshot?.mcpServers ?? []).map((server) => {
        const id = pluginMcpServerId(record.installId, server.serverKey);
        const componentKey = `mcp:${server.serverKey}`;
        const runtimeName =
          resolvedMcpNamesById.get(id) ??
          buildPluginMcpServerName({
            canonicalId: record.canonicalId,
            pluginName: snapshot?.manifest.name ?? record.canonicalId,
            serverKey: server.serverKey,
            serverCount: snapshot?.mcpServers.length ?? 1,
          });
        return {
          serverId: id,
          serverKey: server.serverKey,
          componentKey,
          disabled: disabled.has(componentKey),
          runtimeName,
          // The Operator id set is authoritative; a snapshot captured before the
          // setting changed must not keep showing the previous exposure.
          exposure: directExposureMcpIdSet.has(id) ? "direct" : "deferred",
          ...(server.recommendedExposure === undefined
            ? {}
            : { recommendedExposure: server.recommendedExposure }),
          transportType: server.transport.type,
        };
      }),
      hooks,
      hookCount: snapshot ? countPluginHooks(snapshot.hooks) : 0,
      warnings: snapshot?.warnings ?? [],
      componentDiagnostics: snapshot?.componentDiagnostics ?? [],
    };
  };

  const reloadOneLocked = async (
    installId: string,
    activeTransition = false,
    onCommitted?: () => Promise<void>
  ): Promise<PluginOverviewItem | null> => {
    const existing = await repo.findById(installId);
    if (!existing) {
      recordsById.delete(installId);
      snapshotsById.delete(installId);
      watchPathsById.delete(installId);
      lastKnownMcpByInstallId.delete(installId);
      clearLaunchVerification(installId);
      await reconcileMcp();
      return null;
    }

    clearLaunchVerification(existing.installId);

    const dirPath = resolveRecordDir(existing);
    if (dirPath === null) {
      snapshotsById.delete(existing.installId);
      const updated = ((await repo.update(existing.installId, {
        status: "broken",
        errorSummary: "Install Record is missing its localPath.",
      })) ?? existing) satisfies InstallRecord;
      recordsById.set(updated.installId, updated);
      if (updated.enabled) {
        await reconcileMcp();
      }
      return toOverview(updated);
    }

    const transitionRecord =
      activeTransition &&
      existing.status === "active" &&
      existing.errorSummary === null &&
      existing.enabled
        ? existing
        : undefined;
    recordsById.set(
      existing.installId,
      transitionRecord ??
        (activeTransition
          ? (recordsById.get(existing.installId) ?? existing)
          : existing)
    );
    const previousSnapshot = snapshotsById.get(existing.installId);
    if (transitionRecord !== undefined) {
      transitioning.add(existing.installId);
    }
    const rollBackTransition = async (): Promise<PluginOverviewItem> => {
      await onCommitted?.();
      recordsById.set(existing.installId, existing);
      if (previousSnapshot !== undefined) {
        snapshotsById.set(existing.installId, previousSnapshot);
      }
      await reconcileMcp();
      transitioning.delete(existing.installId);
      return toOverview(existing);
    };
    if (existing.installMode === "managed-copy") {
      const integrity = checkManagedRevisionIntegrity(existing, dirPath);
      if (!integrity.ok) {
        if (transitionRecord !== undefined) {
          return await rollBackTransition();
        }
        const quarantined = await quarantineRecordLocked(
          existing,
          integrity.reason,
          existing.pin.integrity
        );
        return toOverview(quarantined);
      }
    }

    const dataDir = paths.ensurePluginDataDir(existing.installId);
    const standaloneSkillFallbackName =
      existing.installMode === "managed-copy" && existing.kind === "skill"
        ? existing.canonicalId.split("/").at(-1)
        : undefined;
    const loaded = loadPluginDirectory(dirPath, {
      pluginDataDir: dataDir,
      currentHostVersion,
      allowStandaloneSkill:
        existing.installMode === "local-link" || existing.kind === "skill",
      ...(standaloneSkillFallbackName === undefined
        ? {}
        : { standaloneSkillFallbackName }),
      allowStandaloneMcp: existing.kind === "mcp-server",
    });

    if (!loaded.ok) {
      snapshotsById.delete(existing.installId);
      const updated = ((await repo.update(existing.installId, {
        status: "broken",
        errorSummary: loaded.message,
      })) ?? existing) satisfies InstallRecord;
      recordsById.set(updated.installId, updated);
      await onCommitted?.();
      if (updated.enabled) {
        // A reload can remove only an MCP declaration or change the host version requirement.
        await reconcileMcp();
      }
      return toOverview(updated);
    }

    snapshotsById.set(existing.installId, {
      rootPath: loaded.rootPath,
      dataDir,
      manifest: loaded.manifest,
      skills: loaded.skills,
      mcpServers: loaded.mcpServers,
      hooks: loaded.hooks,
      warnings: loaded.warnings,
      componentDiagnostics: loaded.componentDiagnostics,
      watchPaths: loaded.watchPaths,
    });
    watchPathsById.set(existing.installId, loaded.watchPaths);

    const updated: InstallRecord =
      existing.installMode === "local-link"
        ? ((await repo.update(existing.installId, {
            kind: loaded.kind,
            format: loaded.format,
            pin: { ...existing.pin, version: loaded.manifest.version },
            status: "active",
            errorSummary: null,
          })) ?? existing)
        : (transitionRecord ?? existing).status === "active" &&
            (transitionRecord ?? existing).errorSummary === null
          ? (transitionRecord ?? existing)
          : ((await repo.update(existing.installId, {
              status: "active",
              errorSummary: null,
            })) ?? existing);
    recordsById.set(updated.installId, updated);
    await onCommitted?.();
    if (existing.installMode === "local-link") {
      watcher.updateWatchTargets(existing.installId, loaded.watchPaths);
    }
    mcpHost.resetPluginBreakers?.(existing.installId);
    if (transitionRecord === undefined) {
      if (existing.installMode !== "managed-copy" || existing.enabled) {
        await reconcileMcp();
      }
      return toOverview(updated);
    }
    // A replacement snapshot must be visible before any external MCP gate can inspect the lease.
    const overview = toOverview(updated);
    if (activeTransition) {
      await reconcileMcp();
    }
    transitioning.delete(existing.installId);
    return overview;
  };

  const watcher = createLocalLinkWatcher({
    onChange: async (installId) => {
      await serialize(async () => {
        await reloadOneLocked(installId);
      });
    },
  });

  const getActiveSkillEntries = (): PluginSkillEntry[] => {
    const entries: PluginSkillEntry[] = [];
    for (const { record, snapshot } of activeSnapshots()) {
      const disabled = new Set(record.disabledComponents);
      const origin: "plugin" | "registry" =
        record.kind === "skill" ? "registry" : "plugin";
      for (const skill of snapshot.skills) {
        if (disabled.has(`skill:${skill.name}`)) {
          continue;
        }
        entries.push({
          installId: record.installId,
          canonicalId: record.canonicalId,
          pluginName: snapshot.manifest.name,
          origin,
          category: "global",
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
        watchPathsById.clear();
        lastKnownMcpByInstallId.clear();

        for (const record of all) {
          recordsById.set(record.installId, record);
          await reloadOneLocked(record.installId);
          if (record.installMode === "local-link" && record.localPath) {
            watcher.watchDirectory(
              record.installId,
              record.localPath,
              snapshotsById.get(record.installId)?.watchPaths ??
                watchPathsById.get(record.installId)
            );
          }
        }

        if (revisionLeases !== undefined) {
          const retainedByInstallId = new Map<string, Set<string>>();
          for (const record of recordsById.values()) {
            if (record.installMode !== "managed-copy") {
              continue;
            }
            const retained = new Set<string>([record.activeRevision]);
            if (record.previousRevision !== null) {
              retained.add(record.previousRevision);
            }
            retainedByInstallId.set(record.installId, retained);
          }
          revisionLeases.sweepOrphanedRevisions({
            pluginsRootDir: paths.getPluginsRootDir(),
            stagingRootDir: paths.getPluginStagingRootDir(),
            retainedByInstallId,
          });
        }
      });
    },

    async stop(): Promise<void> {
      watcher.close();
      await mutationQueue;
    },

    async list(): Promise<PluginOverviewItem[]> {
      if (listDirectExposureMcpIds !== undefined) {
        directExposureMcpIdSet = new Set(await listDirectExposureMcpIds());
      }
      const records = await repo.listAll();
      return records.map((record) => toOverview(record));
    },

    async get(installId: string): Promise<PluginOverviewItem> {
      if (listDirectExposureMcpIds !== undefined) {
        directExposureMcpIdSet = new Set(await listDirectExposureMcpIds());
      }
      const record = await repo.findById(installId);
      if (!record) {
        throw new ApiError("PLUGIN_NOT_FOUND", { data: { installId } });
      }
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
          dataDir: pluginDataDir,
          manifest: loaded.manifest,
          skills: loaded.skills,
          mcpServers: loaded.mcpServers,
          hooks: loaded.hooks,
          warnings: loaded.warnings,
          componentDiagnostics: loaded.componentDiagnostics,
          watchPaths: loaded.watchPaths,
        });
        watchPathsById.set(record.installId, loaded.watchPaths);

        watcher.watchDirectory(
          record.installId,
          loaded.rootPath,
          loaded.watchPaths
        );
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

    /** Update the custom runtime name of a standalone `mcp-server` Install Record to resolve name collisions. */
    async setMcpRuntimeName(
      installId: string,
      runtimeName: string | null
    ): Promise<PluginOverviewItem> {
      return await serialize(async () => {
        const existing = await repo.findById(installId);
        if (!existing) {
          throw new ApiError("PLUGIN_NOT_FOUND", { data: { installId } });
        }
        if (existing.kind !== "mcp-server") {
          throw new ApiError("BAD_REQUEST", {
            message:
              'Custom "runtimeName" is supported only for standalone "mcp-server" Install Records.',
          });
        }
        if (runtimeName !== null && !isValidMcpServerName(runtimeName)) {
          throw new ApiError("BAD_REQUEST", {
            message: `Invalid MCP runtimeName "${runtimeName}".`,
          });
        }
        const updated = await repo.update(installId, { runtimeName });
        if (!updated) {
          throw new ApiError("PLUGIN_NOT_FOUND", { data: { installId } });
        }
        recordsById.set(updated.installId, updated);
        await reconcileMcp();
        return toOverview(updated);
      });
    },

    /** Toggle one stable component key (`skill:<name>`, `mcp:<key>`, `hook:<id|hash>`) globally. */
    async setComponentEnabled(
      installId: string,
      componentKey: string,
      enabled: boolean,
      toggleOptions: { readonly confirmGuardHook?: boolean } = {}
    ): Promise<PluginOverviewItem> {
      return await serialize(async () => {
        const existing = await repo.findById(installId);
        if (!existing) {
          throw new ApiError("PLUGIN_NOT_FOUND", { data: { installId } });
        }
        const current =
          (await loadLatestRevision(installId, existing.activeRevision)) ??
          existing;

        const snapshot = snapshotsById.get(installId);
        if (!enabled && componentKey.startsWith("hook:") && snapshot) {
          let isGuard = false;
          for (const [eventName, handlers] of Object.entries(snapshot.hooks)) {
            if (!handlers) {
              continue;
            }
            const event = eventName as PluginHookEvent;
            for (const handler of handlers) {
              if (
                stableHookKey(event, handler, snapshot.rootPath) ===
                  componentKey &&
                isFailClosedPluginHook(event, handler)
              ) {
                isGuard = true;
              }
            }
          }
          if (isGuard && toggleOptions.confirmGuardHook !== true) {
            throw new ApiError("PLUGIN_GUARD_HOOK_CONFIRM_REQUIRED", {
              data: { installId, hookKeys: [componentKey] },
            });
          }
        }

        const nextDisabled = new Set(current.disabledComponents);
        if (enabled) {
          nextDisabled.delete(componentKey);
        } else {
          nextDisabled.add(componentKey);
        }

        const updated =
          (await repo.update(installId, {
            disabledComponents: [...nextDisabled].toSorted(),
          })) ?? current;
        recordsById.set(updated.installId, updated);
        if (componentKey.startsWith("mcp:")) {
          await reconcileMcp();
        }
        return toOverview(updated);
      });
    },

    /** Mute or unmute every Plugin Hook declared by one Install Record. */
    async setAllHooksMuted(
      installId: string,
      muted: boolean,
      muteOptions: { readonly confirmGuardHook?: boolean } = {}
    ): Promise<PluginOverviewItem> {
      return await serialize(async () => {
        const existing = await repo.findById(installId);
        if (!existing) {
          throw new ApiError("PLUGIN_NOT_FOUND", { data: { installId } });
        }
        const current =
          (await loadLatestRevision(installId, existing.activeRevision)) ??
          existing;

        const snapshot = snapshotsById.get(installId);
        const allHookKeys: string[] = [];
        const guardHookKeys: string[] = [];
        if (snapshot) {
          for (const [eventName, handlers] of Object.entries(snapshot.hooks)) {
            if (!handlers) {
              continue;
            }
            const event = eventName as PluginHookEvent;
            for (const handler of handlers) {
              const key = stableHookKey(event, handler, snapshot.rootPath);
              allHookKeys.push(key);
              if (isFailClosedPluginHook(event, handler)) {
                guardHookKeys.push(key);
              }
            }
          }
        }

        const nextDisabled = new Set(current.disabledComponents);
        if (muted) {
          const unmutedGuards = guardHookKeys.filter(
            (key) => !nextDisabled.has(key)
          );
          if (
            unmutedGuards.length > 0 &&
            muteOptions.confirmGuardHook !== true
          ) {
            throw new ApiError("PLUGIN_GUARD_HOOK_CONFIRM_REQUIRED", {
              data: { installId, hookKeys: unmutedGuards },
            });
          }
          for (const key of allHookKeys) {
            nextDisabled.add(key);
          }
        } else {
          for (const key of allHookKeys) {
            nextDisabled.delete(key);
          }
        }

        const updated =
          (await repo.update(installId, {
            disabledComponents: [...nextDisabled].toSorted(),
          })) ?? current;
        recordsById.set(updated.installId, updated);
        return toOverview(updated);
      });
    },

    /** Explicitly verify `managed-copy` integrity, quarantining the record on mismatch or missing files. */
    async verifyIntegrity(
      installId: string
    ): Promise<PluginIntegrityVerificationResult> {
      return await serialize(async () => {
        const known = recordsById.get(installId);
        const record =
          known !== undefined
            ? await loadLatestRevision(installId, known.activeRevision)
            : await repo.findById(installId);
        if (!record) {
          throw new ApiError("PLUGIN_NOT_FOUND", { data: { installId } });
        }
        if (record.installMode !== "managed-copy") {
          return {
            installId: record.installId,
            canonicalId: record.canonicalId,
            status: record.status,
            intact: true,
          };
        }
        const dirPath = paths.getPluginRevisionDir(
          record.installId,
          record.activeRevision
        );
        const check = checkManagedRevisionIntegrity(record, dirPath);
        if (check.ok) {
          return {
            installId: record.installId,
            canonicalId: record.canonicalId,
            status: record.status,
            intact: true,
            ...(record.pin.integrity === undefined
              ? {}
              : {
                  expected: record.pin.integrity,
                  actual: record.pin.integrity,
                }),
          };
        }
        const quarantined = await quarantineRecordLocked(record, check.reason);
        return {
          installId: quarantined.installId,
          canonicalId: quarantined.canonicalId,
          status: quarantined.status,
          intact: false,
          ...(check.expected === undefined ? {} : { expected: check.expected }),
          ...(check.actual === undefined ? {} : { actual: check.actual }),
          error: check.reason,
        };
      });
    },

    /**
     * Integrity gate executed before the first local subprocess launch (Plugin Hook
     * or local `stdio` MCP Server) for a `managed-copy` Install Revision (ADR 0089 §6.6).
     */
    async verifyBeforeSubprocessLaunch(
      installId: string,
      launchTarget = "default"
    ): Promise<
      { readonly ok: true } | { readonly ok: false; readonly reason: string }
    > {
      const known = recordsById.get(installId);
      const record = await serialize(async () =>
        known === undefined
          ? await repo.findById(installId)
          : await loadLatestRevision(installId, known.activeRevision)
      );
      if (!record || record.installMode !== "managed-copy") {
        return { ok: true };
      }
      if (record.status === "quarantined") {
        return {
          ok: false,
          reason:
            record.errorSummary ??
            `Plugin "${record.canonicalId}" is quarantined.`,
        };
      }
      const key = `${record.installId}\0${record.activeRevision}\0${launchTarget}`;
      if (launchVerifiedRevisions.has(key)) {
        return { ok: true };
      }
      const dirPath = paths.getPluginRevisionDir(
        record.installId,
        record.activeRevision
      );
      const check = checkManagedRevisionIntegrity(record, dirPath);
      if (check.ok) {
        launchVerifiedRevisions.add(key);
        return { ok: true };
      }
      await serialize(async () => {
        const latest = await repo.findById(installId);
        if (
          latest?.installMode !== "managed-copy" ||
          latest.status === "broken"
        ) {
          return;
        }
        if (latest.pin.integrity !== record.pin.integrity) {
          await restoreReplacementLocked(latest);
          return;
        }
        const latestDir = resolveRecordDir(latest);
        if (
          latest.activeRevision !== record.activeRevision ||
          latestDir === null ||
          !checkManagedRevisionIntegrity(latest, latestDir).ok
        ) {
          await quarantineRecordLocked(
            latest,
            check.reason,
            record.pin.integrity
          );
        }
      });
      return { ok: false, reason: check.reason };
    },

    /** Whether `(installId, revision)` is currently retained as active or previous slot. */
    isRevisionRetained(installId: string, revision: string): boolean {
      const record = recordsById.get(installId);
      if (!record || record.installMode !== "managed-copy") {
        return false;
      }
      return (
        record.activeRevision === revision ||
        record.previousRevision === revision
      );
    },

    /** Return all tracked Install Records (active, quarantined, and broken) with optional loaded snapshots. */
    listAllRecords(): readonly {
      readonly record: InstallRecord;
      readonly snapshot: LoadedPluginSnapshot | null;
    }[] {
      return [...recordsById.values()].map((record) => ({
        record,
        snapshot: snapshotsById.get(record.installId) ?? null,
      }));
    },

    /** Run a mutation on the shared plugin lifecycle serialization queue. */
    runSerialized: serialize,

    /** Reload one record while already inside `runSerialized`. */
    async reloadUnlocked(
      installId: string
    ): Promise<PluginOverviewItem | null> {
      return await reloadOneLocked(installId);
    },

    /** Load replacement revisions before releasing a repair response to a concurrent MCP launch. */
    async replaceRevisionsUnlocked(
      installId: string
    ): Promise<PluginOverviewItem> {
      const overview = await reloadOneLocked(installId, true);
      if (overview === null) {
        throw new ApiError("PLUGIN_NOT_FOUND", { data: { installId } });
      }
      return overview;
    },

    /** Evict in-memory state, watcher, and MCP credentials for deleted records (caller holds serialization queue). */
    async evictRecordsUnlocked(installIds: readonly string[]): Promise<void> {
      const evicted: {
        readonly installId: string;
        readonly canonicalId: string;
      }[] = [];
      for (const installId of installIds) {
        const record = recordsById.get(installId);
        if (record) {
          evicted.push({
            installId: record.installId,
            canonicalId: record.canonicalId,
          });
        }
        watcher.unwatch(installId);
        recordsById.delete(installId);
        snapshotsById.delete(installId);
        watchPathsById.delete(installId);
        lastKnownMcpByInstallId.delete(installId);
        clearLaunchVerification(installId);
        await mcpHost.forgetPlugin(installId);
      }
      if (evicted.length > 0) {
        await onRecordsEvicted?.(evicted);
      }
      await reconcileMcp();
    },

    /** Recompute Operator-scope MCP snapshots and reconcile `McpHost` after config or secret edits. */
    async reconcileMcp(): Promise<void> {
      await serialize(async () => {
        await reconcileMcp();
      });
    },

    /** Return loaded runtime snapshot for one Install Record, or null when broken/unloaded. */
    getLoadedSnapshot(installId: string): LoadedPluginSnapshot | null {
      return snapshotsById.get(installId) ?? null;
    },

    /** Return declared `config` schema for one installed canonicalId, if loaded. */
    getManifestSchema(canonicalId: string) {
      for (const record of recordsById.values()) {
        if (record.canonicalId === canonicalId) {
          return snapshotsById.get(record.installId)?.manifest.config;
        }
      }
    },

    /** Return all currently loaded Install Records with their parsed snapshots for per-session scope resolution. */
    listLoadedRecords(): readonly {
      readonly record: InstallRecord;
      readonly snapshot: LoadedPluginSnapshot;
    }[] {
      const items: {
        readonly record: InstallRecord;
        readonly snapshot: LoadedPluginSnapshot;
      }[] = [];
      for (const record of recordsById.values()) {
        const snapshot = snapshotsById.get(record.installId);
        if (snapshot) {
          items.push({ record, snapshot });
        }
      }
      return items;
    },

    /** Synchronize in-memory ledger cache for records whose metadata changed in DB (caller holds serialization queue). */
    async refreshRecordsUnlocked(installIds: readonly string[]): Promise<void> {
      for (const installId of installIds) {
        const record = await repo.findById(installId);
        if (record) {
          recordsById.set(record.installId, record);
        }
      }
    },

    getActiveMcpServers(): readonly RuntimeMcpServer[] {
      return activeMcpSnapshot;
    },

    getActiveReadOnlyDirs(): string[] {
      const dirs: string[] = [];
      for (const { snapshot } of activeSnapshots()) {
        if (existsSync(snapshot.rootPath)) {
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
      for (const { record, snapshot } of activeSnapshots()) {
        const disabled = new Set(record.disabledComponents);
        const filtered: Record<
          string,
          NonNullable<PluginHooksSpec["PreToolUse"]>
        > = {};
        for (const [event, handlers] of Object.entries(snapshot.hooks)) {
          if (!handlers) {
            continue;
          }
          const kept = handlers.filter(
            (handler) =>
              !disabled.has(
                stableHookKey(
                  event as PluginHookEvent,
                  handler,
                  snapshot.rootPath
                )
              )
          );
          if (kept.length > 0) {
            filtered[event] = kept;
          }
        }
        const hooksSpec = filtered as PluginHooksSpec;
        if (countPluginHooks(hooksSpec) > 0) {
          result.push({
            installId: record.installId,
            canonicalId: record.canonicalId,
            hooks: hooksSpec,
          });
        }
      }
      return result;
    },
  };
}

export type PluginService = ReturnType<typeof createPluginService>;
