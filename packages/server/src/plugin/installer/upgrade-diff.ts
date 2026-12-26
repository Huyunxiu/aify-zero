import path from "node:path";

import type {
  ConfigFieldSpec,
  InstallRecord,
  MutedHookKeyChange,
  PluginConfigDiffEntry,
  PluginDependencyDiffEntry,
  PluginHookDiffEntry,
  PluginHookDiffSnapshot,
  PluginHookEvent,
  PluginHookHandlerSpec,
  PluginHooksSpec,
  PluginMcpDiffEntry,
  PluginMcpDiffSnapshot,
} from "@workspace/shared/plugin";

import {
  extractHookScriptPath,
  normalizeHookCommand,
  stableHookKey,
} from "../hook-key";
import type { LoadedPluginMcpServer } from "../manifest-loader";
import { PLUGIN_ROOT_TOKEN } from "../path-containment";
import { resolvePluginMcpRuntimeName } from "../plugin.service";

interface NormalizedHookDescriptor {
  readonly event: PluginHookEvent;
  readonly hookKey: string;
  readonly id?: string;
  readonly snapshot: PluginHookDiffSnapshot;
}

function normalizeRootToken(value: string, rootPath?: string): string {
  if (!rootPath) {
    return value;
  }
  const resolved = path.resolve(rootPath);
  const posixRoot = resolved.replaceAll("\\", "/");
  return value
    .replaceAll(resolved, PLUGIN_ROOT_TOKEN)
    .replaceAll(posixRoot, PLUGIN_ROOT_TOKEN);
}

function serializeMatcher(
  matcher: PluginHookHandlerSpec["matcher"]
): string | undefined {
  if (matcher === undefined) {
    return undefined;
  }
  if (typeof matcher === "string") {
    return matcher;
  }
  return JSON.stringify({
    ...(matcher.toolProfile === undefined
      ? {}
      : { toolProfile: matcher.toolProfile }),
    ...(matcher.toolName === undefined ? {} : { toolName: matcher.toolName }),
  });
}

function mcpSnapshotOf(
  server: LoadedPluginMcpServer,
  rootPath?: string
): PluginMcpDiffSnapshot {
  if (server.transport.type === "stdio") {
    return {
      transportType: "stdio",
      command: normalizeRootToken(server.transport.command, rootPath),
      args: server.transport.args.map((arg) =>
        normalizeRootToken(arg, rootPath)
      ),
      ...(server.auth === undefined ? {} : { authType: server.auth.type }),
    };
  }
  return {
    transportType: server.transport.type,
    url: server.transport.url,
    headerKeys: Object.keys(server.transport.headers).toSorted(),
    ...(server.auth === undefined ? {} : { authType: server.auth.type }),
  };
}

function collectHookDescriptors(
  hooks: PluginHooksSpec,
  rootPath?: string
): NormalizedHookDescriptor[] {
  const result: NormalizedHookDescriptor[] = [];
  for (const [eventName, handlers] of Object.entries(hooks)) {
    if (!handlers) {
      continue;
    }
    const event = eventName as PluginHookEvent;
    for (const handler of handlers) {
      const hookKey = stableHookKey(event, handler, rootPath);
      const matcher = serializeMatcher(handler.matcher);
      result.push({
        event,
        hookKey,
        ...(handler.id === undefined ? {} : { id: handler.id }),
        snapshot: {
          command: normalizeHookCommand(handler, rootPath),
          scriptPath: extractHookScriptPath(handler, rootPath),
          onError: handler.onError ?? "continue",
          ...(matcher === undefined ? {} : { matcher }),
        },
      });
    }
  }
  return result;
}

export interface ComputePluginUpgradeDiffInput {
  readonly canonicalId: string;
  readonly record: Pick<
    InstallRecord,
    "kind" | "runtimeName" | "disabledComponents"
  >;
  readonly before: {
    readonly rootPath?: string;
    readonly pluginName: string;
    readonly mcpServers: readonly LoadedPluginMcpServer[];
    readonly hooks: PluginHooksSpec;
    readonly configSchema: Readonly<Record<string, ConfigFieldSpec>>;
    readonly registryDependencies: Readonly<Record<string, string>>;
  } | null;
  readonly after: {
    readonly rootPath: string;
    readonly pluginName: string;
    readonly kind: InstallRecord["kind"];
    readonly mcpServers: readonly LoadedPluginMcpServer[];
    readonly hooks: PluginHooksSpec;
    readonly configSchema: Readonly<Record<string, ConfigFieldSpec>>;
    readonly registryDependencies: Readonly<Record<string, string>>;
  };
  readonly storedConfigKeys: ReadonlySet<string>;
}

export interface ComputedPluginUpgradeDiff {
  readonly mcpChanges: PluginMcpDiffEntry[];
  readonly hookChanges: PluginHookDiffEntry[];
  readonly mutedHookKeyChanges: MutedHookKeyChange[];
  readonly dependencyChanges: PluginDependencyDiffEntry[];
  readonly configChanges: PluginConfigDiffEntry[];
  /** Updated `disabledComponents` keeping matched changed muted hooks muted by default. */
  readonly nextDisabledComponents: string[];
}

/**
 * Compute the security diff between the currently installed revision and a
 * staged candidate revision, including muted hook key drift detection (ADR 0089 §6.3, §6.5).
 */
export function computePluginUpgradeDiff(
  input: ComputePluginUpgradeDiffInput
): ComputedPluginUpgradeDiff {
  const { canonicalId, record, before, after, storedConfigKeys } = input;

  // 1. MCP Server changes (command, args, url, transport type, headers, auth).
  const mcpChanges: PluginMcpDiffEntry[] = [];
  const beforeMcp = new Map(
    (before?.mcpServers ?? []).map((srv) => [srv.serverKey, srv])
  );
  const afterMcp = new Map(after.mcpServers.map((srv) => [srv.serverKey, srv]));
  const allMcpKeys = [
    ...new Set([...beforeMcp.keys(), ...afterMcp.keys()]),
  ].toSorted();

  for (const serverKey of allMcpKeys) {
    const prev = beforeMcp.get(serverKey);
    const next = afterMcp.get(serverKey);
    const runtimeName = resolvePluginMcpRuntimeName({
      kind: next ? after.kind : record.kind,
      canonicalId,
      pluginName: next ? after.pluginName : (before?.pluginName ?? canonicalId),
      serverKey,
      serverCount: next
        ? after.mcpServers.length
        : (before?.mcpServers.length ?? 1),
      runtimeName: record.runtimeName,
    });

    if (prev === undefined && next !== undefined) {
      mcpChanges.push({
        canonicalId,
        serverKey,
        runtimeName,
        change: "added",
        after: mcpSnapshotOf(next, after.rootPath),
      });
      continue;
    }
    if (prev !== undefined && next === undefined) {
      mcpChanges.push({
        canonicalId,
        serverKey,
        runtimeName,
        change: "removed",
        before: mcpSnapshotOf(prev, before?.rootPath),
      });
      continue;
    }
    if (prev !== undefined && next !== undefined) {
      const beforeSnap = mcpSnapshotOf(prev, before?.rootPath);
      const afterSnap = mcpSnapshotOf(next, after.rootPath);
      if (JSON.stringify(beforeSnap) !== JSON.stringify(afterSnap)) {
        mcpChanges.push({
          canonicalId,
          serverKey,
          runtimeName,
          change: "changed",
          before: beforeSnap,
          after: afterSnap,
        });
      }
    }
  }

  // 2. Plugin Hook changes and muted hook key drift tracking.
  const hookChanges: PluginHookDiffEntry[] = [];
  const beforeHooks = before
    ? collectHookDescriptors(before.hooks, before.rootPath)
    : [];
  const afterHooks = collectHookDescriptors(after.hooks, after.rootPath);

  const beforeHookByKey = new Map(beforeHooks.map((h) => [h.hookKey, h]));
  const afterHookByKey = new Map(afterHooks.map((h) => [h.hookKey, h]));
  const allHookKeys = [
    ...new Set([...beforeHookByKey.keys(), ...afterHookByKey.keys()]),
  ].toSorted();

  for (const hookKey of allHookKeys) {
    const prev = beforeHookByKey.get(hookKey);
    const next = afterHookByKey.get(hookKey);
    if (prev === undefined && next !== undefined) {
      hookChanges.push({
        canonicalId,
        event: next.event,
        hookKey,
        ...(next.id === undefined ? {} : { id: next.id }),
        change: "added",
        after: next.snapshot,
      });
      continue;
    }
    if (prev !== undefined && next === undefined) {
      hookChanges.push({
        canonicalId,
        event: prev.event,
        hookKey,
        ...(prev.id === undefined ? {} : { id: prev.id }),
        change: "removed",
        before: prev.snapshot,
      });
      continue;
    }
    if (
      prev !== undefined &&
      next !== undefined &&
      JSON.stringify(prev.snapshot) !== JSON.stringify(next.snapshot)
    ) {
      hookChanges.push({
        canonicalId,
        event: next.event,
        hookKey,
        ...(next.id === undefined ? {} : { id: next.id }),
        change: "changed",
        before: prev.snapshot,
        after: next.snapshot,
      });
    }
  }

  // Carry over previously muted hooks whose stable key changed, and warn the Operator.
  const mutedHookKeyChanges: MutedHookKeyChange[] = [];
  const nextDisabledSet = new Set(record.disabledComponents);
  const unmatchedNewHooks = afterHooks.filter(
    (h) => !beforeHookByKey.has(h.hookKey)
  );
  const claimedNewKeys = new Set<string>();

  for (const disabledKey of record.disabledComponents) {
    if (!disabledKey.startsWith("hook:")) {
      continue;
    }
    if (afterHookByKey.has(disabledKey)) {
      continue;
    }

    const oldHook = beforeHookByKey.get(disabledKey);
    if (!oldHook) {
      continue;
    }

    const sameEventCandidates = unmatchedNewHooks.filter(
      (candidate) =>
        candidate.event === oldHook.event &&
        !claimedNewKeys.has(candidate.hookKey)
    );

    const matched =
      sameEventCandidates.find(
        (candidate) =>
          candidate.snapshot.scriptPath !== "" &&
          candidate.snapshot.scriptPath === oldHook.snapshot.scriptPath
      ) ??
      sameEventCandidates.find(
        (candidate) => candidate.snapshot.command === oldHook.snapshot.command
      ) ??
      (sameEventCandidates.length === 1 ? sameEventCandidates[0] : undefined);

    if (matched) {
      claimedNewKeys.add(matched.hookKey);
      nextDisabledSet.add(matched.hookKey);
      mutedHookKeyChanges.push({
        canonicalId,
        event: oldHook.event,
        previousHookKey: disabledKey,
        nextHookKey: matched.hookKey,
        keptMutedByDefault: true,
        reason: `Previously muted hook key "${disabledKey}" changed to "${matched.hookKey}" in the new version; kept muted by default.`,
      });
    } else {
      mutedHookKeyChanges.push({
        canonicalId,
        event: oldHook.event,
        previousHookKey: disabledKey,
        nextHookKey: null,
        keptMutedByDefault: false,
        reason: `Previously muted hook key "${disabledKey}" is no longer present in the new version.`,
      });
    }
  }

  // 3. Registry dependency changes.
  const dependencyChanges: PluginDependencyDiffEntry[] = [];
  const beforeDeps = before?.registryDependencies ?? {};
  const afterDeps = after.registryDependencies;
  const allDepIds = [
    ...new Set([...Object.keys(beforeDeps), ...Object.keys(afterDeps)]),
  ].toSorted();
  for (const depId of allDepIds) {
    const prevRange = beforeDeps[depId];
    const nextRange = afterDeps[depId];
    if (prevRange === undefined && nextRange !== undefined) {
      dependencyChanges.push({
        canonicalId: depId,
        action: "install",
        toRange: nextRange,
      });
    } else if (prevRange !== undefined && nextRange === undefined) {
      dependencyChanges.push({
        canonicalId: depId,
        action: "remove",
        fromRange: prevRange,
      });
    } else if (
      prevRange !== undefined &&
      nextRange !== undefined &&
      prevRange !== nextRange
    ) {
      dependencyChanges.push({
        canonicalId: depId,
        action: "upgrade",
        fromRange: prevRange,
        toRange: nextRange,
      });
    }
  }

  // 4. Configuration and Managed Secret schema changes.
  const configChanges: PluginConfigDiffEntry[] = [];
  const beforeSchema = before?.configSchema ?? {};
  const afterSchema = after.configSchema;
  const allConfigKeys = [
    ...new Set([...Object.keys(beforeSchema), ...Object.keys(afterSchema)]),
  ].toSorted();
  for (const key of allConfigKeys) {
    const prevSpec = beforeSchema[key];
    const nextSpec = afterSchema[key];
    if (prevSpec === undefined && nextSpec !== undefined) {
      const restored = storedConfigKeys.has(key);
      configChanges.push({
        canonicalId,
        key,
        isSecret: nextSpec.secret === true,
        change: restored
          ? "restored"
          : nextSpec.required === true
            ? "added-required"
            : "added-optional",
      });
    } else if (prevSpec !== undefined && nextSpec === undefined) {
      configChanges.push({
        canonicalId,
        key,
        isSecret: prevSpec.secret === true,
        change: "deprecated",
      });
    } else if (
      prevSpec !== undefined &&
      nextSpec !== undefined &&
      prevSpec.required !== true &&
      nextSpec.required === true
    ) {
      configChanges.push({
        canonicalId,
        key,
        isSecret: nextSpec.secret === true,
        change: "added-required",
      });
    }
  }

  return {
    mcpChanges,
    hookChanges,
    mutedHookKeyChanges,
    dependencyChanges,
    configChanges,
    nextDisabledComponents: [...nextDisabledSet].toSorted(),
  };
}
