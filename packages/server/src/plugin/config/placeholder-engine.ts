import { createHash } from "node:crypto";

import type { McpServerTransport } from "@workspace/agent";
import {
  isFailClosedPluginHook,
  isSafeSecretTransportUrl,
} from "@workspace/shared/plugin";
import type {
  ComponentConfigHealth,
  ConfigFieldValue,
  PluginHookEvent,
  PluginHookHandlerSpec,
  PluginHookMatcher,
  PluginHooksSpec,
} from "@workspace/shared/plugin";

import type { LoadedPluginMcpServer } from "../manifest-loader";

const PLACEHOLDER_REGEX = /\$\{(config|secret)\.([a-zA-Z0-9._-]+)\}/g;

export interface PlaceholderResolutionContext {
  readonly configValues: ReadonlyMap<string, ConfigFieldValue>;
  readonly secretValues: ReadonlyMap<string, string>;
  readonly blockedSecretKeys: ReadonlySet<string>;
}

interface StringInterpolationResult {
  readonly value: string;
  readonly missingKeys: string[];
  readonly blockedSecretKeys: string[];
  readonly usedSecrets: string[];
  readonly referencesSecret: boolean;
}

function formatConfigValue(value: ConfigFieldValue): string {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.join(",");
  }
  return String(value);
}

function interpolateString(
  template: string,
  ctx: PlaceholderResolutionContext
): StringInterpolationResult {
  const missingKeys: string[] = [];
  const blockedSecretKeys: string[] = [];
  const usedSecrets: string[] = [];
  let referencesSecret = false;

  const value = template.replaceAll(
    PLACEHOLDER_REGEX,
    (match, kind: string, key: string) => {
      if (kind === "config") {
        const cfg = ctx.configValues.get(key);
        if (cfg === undefined) {
          missingKeys.push(key);
          return match;
        }
        return formatConfigValue(cfg);
      }
      referencesSecret = true;
      if (ctx.blockedSecretKeys.has(key)) {
        blockedSecretKeys.push(key);
        return match;
      }
      const secret = ctx.secretValues.get(key);
      if (secret === undefined || secret.length === 0) {
        missingKeys.push(key);
        return match;
      }
      usedSecrets.push(secret);
      return secret;
    }
  );

  return {
    value,
    missingKeys,
    blockedSecretKeys,
    usedSecrets,
    referencesSecret,
  };
}

function interpolateRecord(
  record: Readonly<Record<string, string>>,
  ctx: PlaceholderResolutionContext
): {
  readonly value: Record<string, string>;
  readonly missingKeys: string[];
  readonly blockedSecretKeys: string[];
  readonly usedSecrets: string[];
  readonly referencesSecret: boolean;
} {
  const value: Record<string, string> = {};
  const missingKeys: string[] = [];
  const blockedSecretKeys: string[] = [];
  const usedSecrets: string[] = [];
  let referencesSecret = false;

  for (const [k, raw] of Object.entries(record)) {
    const res = interpolateString(raw, ctx);
    value[k] = res.value;
    missingKeys.push(...res.missingKeys);
    blockedSecretKeys.push(...res.blockedSecretKeys);
    usedSecrets.push(...res.usedSecrets);
    if (res.referencesSecret) {
      referencesSecret = true;
    }
  }

  return {
    value,
    missingKeys,
    blockedSecretKeys,
    usedSecrets,
    referencesSecret,
  };
}

function uniqueSorted(items: readonly string[]): string[] {
  return [...new Set(items)].toSorted();
}

function buildNeedsConfigReason(
  missingKeys: readonly string[],
  blockedSecretKeys: readonly string[]
): string {
  return blockedSecretKeys.length > 0
    ? `Secret inheritance blocked by URL override for: ${blockedSecretKeys.join(", ")}.`
    : `Missing required configuration for: ${missingKeys.join(", ")}.`;
}

export interface ResolvedMcpServerResult {
  readonly server: LoadedPluginMcpServer | null;
  readonly health: ComponentConfigHealth;
  readonly usedSecrets: readonly string[];
}

/**
 * Resolve `${config.<key>}` and `${secret.<key>}` placeholders inside one
 * Plugin MCP Server specification with per-component `needs-config` isolation
 * and non-loopback `http://` secret transport rejection.
 *
 * Per ADR 0089 §5.2, values inject only into MCP `env`, `headers`, `args`, and
 * remote `url` (never stdio `command` or `cwd`).
 */
export function resolvePluginMcpServer(
  server: LoadedPluginMcpServer,
  ctx: PlaceholderResolutionContext
): ResolvedMcpServerResult {
  const componentKey = `mcp:${server.serverKey}`;
  const missingKeys: string[] = [];
  const blockedSecretKeys: string[] = [];
  const usedSecrets: string[] = [];

  if (server.transport.type === "stdio") {
    const args: string[] = [];
    for (const arg of server.transport.args) {
      const res = interpolateString(arg, ctx);
      args.push(res.value);
      missingKeys.push(...res.missingKeys);
      blockedSecretKeys.push(...res.blockedSecretKeys);
      usedSecrets.push(...res.usedSecrets);
    }
    const envRes = interpolateRecord(server.transport.env, ctx);

    missingKeys.push(...envRes.missingKeys);
    blockedSecretKeys.push(...envRes.blockedSecretKeys);
    usedSecrets.push(...envRes.usedSecrets);

    const uniqueMissing = uniqueSorted(missingKeys);
    const uniqueBlocked = uniqueSorted(blockedSecretKeys);
    if (uniqueMissing.length > 0 || uniqueBlocked.length > 0) {
      return {
        server: null,
        health: {
          componentType: "mcp",
          componentKey,
          state: "needs-config",
          missingKeys: uniqueMissing,
          blockedSecretKeys: uniqueBlocked,
          reason: buildNeedsConfigReason(uniqueMissing, uniqueBlocked),
        },
        usedSecrets,
      };
    }

    const transport: McpServerTransport = {
      type: "stdio",
      command: server.transport.command,
      args,
      env: envRes.value,
      ...(server.transport.cwd === undefined
        ? {}
        : { cwd: server.transport.cwd }),
    };

    return {
      server: { ...server, transport },
      health: {
        componentType: "mcp",
        componentKey,
        state: "ready",
        missingKeys: [],
        blockedSecretKeys: [],
      },
      usedSecrets,
    };
  }

  const urlRes = interpolateString(server.transport.url, ctx);
  const headersRes = interpolateRecord(server.transport.headers, ctx);
  missingKeys.push(...urlRes.missingKeys, ...headersRes.missingKeys);
  blockedSecretKeys.push(
    ...urlRes.blockedSecretKeys,
    ...headersRes.blockedSecretKeys
  );
  usedSecrets.push(...urlRes.usedSecrets, ...headersRes.usedSecrets);

  const uniqueMissing = uniqueSorted(missingKeys);
  const uniqueBlocked = uniqueSorted(blockedSecretKeys);
  if (uniqueMissing.length > 0 || uniqueBlocked.length > 0) {
    return {
      server: null,
      health: {
        componentType: "mcp",
        componentKey,
        state: "needs-config",
        missingKeys: uniqueMissing,
        blockedSecretKeys: uniqueBlocked,
        reason: buildNeedsConfigReason(uniqueMissing, uniqueBlocked),
      },
      usedSecrets,
    };
  }

  const carriesSecret = urlRes.referencesSecret || headersRes.referencesSecret;
  if (carriesSecret && !isSafeSecretTransportUrl(urlRes.value)) {
    return {
      server: null,
      health: {
        componentType: "mcp",
        componentKey,
        state: "needs-config",
        missingKeys: [],
        blockedSecretKeys: [],
        reason:
          'Remote MCP servers carrying Managed Secrets require "https://" or a loopback localhost URL.',
      },
      usedSecrets,
    };
  }

  const transport: McpServerTransport = {
    type: server.transport.type,
    url: urlRes.value,
    headers: headersRes.value,
  };

  return {
    server: { ...server, transport },
    health: {
      componentType: "mcp",
      componentKey,
      state: "ready",
      missingKeys: [],
      blockedSecretKeys: [],
    },
    usedSecrets,
  };
}

export interface ResolvedPluginHookEntry {
  readonly event: PluginHookEvent;
  readonly hookKey: string;
  readonly hookId?: string;
  readonly manifestOrder: number;
  readonly handler?: PluginHookHandlerSpec;
  readonly needsConfigBlocking?: {
    readonly missingKeys: readonly string[];
    readonly blockedSecretKeys: readonly string[];
    readonly reason?: string;
    readonly matcher?: PluginHookMatcher;
  };
}

export interface ResolvedHooksResult {
  readonly readyHooks: PluginHooksSpec;
  readonly resolvedHooks: readonly ResolvedPluginHookEntry[];
  readonly health: readonly ComponentConfigHealth[];
  readonly usedSecrets: readonly string[];
}

/**
 * Compute the deterministic component key for one Plugin Hook entry.
 * Shared across config resolution and `Install Record.disabledComponents` filtering.
 */
export function stableHookKey(
  event: PluginHookEvent,
  handler: PluginHookHandlerSpec,
  index: number
): string {
  if (handler.id && handler.id.trim() !== "") {
    return `hook:${handler.id.trim()}`;
  }
  const digest = createHash("sha256")
    .update(JSON.stringify([event, handler.command, index]))
    .digest("hex")
    .slice(0, 8);
  return `hook:${event}:${digest}`;
}

/**
 * Resolve `${config.<key>}` and `${secret.<key>}` placeholders inside a
 * Plugin's hook `env` (ADR 0089 §5.2 — never hook `command`, `args`, or `cwd`).
 *
 * Fail-open hooks degrade to `needs-config` and are omitted from `readyHooks`;
 * fail-closed `PreToolUse` (`onError: "deny"`) hooks report `needs-config-blocking`.
 */
export function resolvePluginHooks(
  hooks: PluginHooksSpec,
  ctx: PlaceholderResolutionContext,
  disabledHookKeys?: ReadonlySet<string>
): ResolvedHooksResult {
  const ready: Partial<Record<PluginHookEvent, PluginHookHandlerSpec[]>> = {};
  const resolvedHooks: ResolvedPluginHookEntry[] = [];
  const health: ComponentConfigHealth[] = [];
  const usedSecrets: string[] = [];
  let manifestOrder = 0;

  for (const [eventKey, handlers] of Object.entries(hooks)) {
    if (!handlers || handlers.length === 0) {
      continue;
    }
    const event = eventKey as PluginHookEvent;
    const readyList: PluginHookHandlerSpec[] = [];

    for (let idx = 0; idx < handlers.length; idx += 1) {
      const handler = handlers[idx]!;
      const componentKey = stableHookKey(event, handler, idx);
      if (disabledHookKeys?.has(componentKey)) {
        continue;
      }
      const envRes =
        handler.env === undefined
          ? undefined
          : interpolateRecord(handler.env, ctx);
      const uniqueMissing = uniqueSorted(envRes?.missingKeys ?? []);
      const uniqueBlocked = uniqueSorted(envRes?.blockedSecretKeys ?? []);
      if (envRes) {
        usedSecrets.push(...envRes.usedSecrets);
      }

      if (uniqueMissing.length > 0 || uniqueBlocked.length > 0) {
        const isFailClosedGuard = isFailClosedPluginHook(event, handler);
        const reason = buildNeedsConfigReason(uniqueMissing, uniqueBlocked);
        health.push({
          componentType: "hook",
          componentKey,
          state: isFailClosedGuard ? "needs-config-blocking" : "needs-config",
          missingKeys: uniqueMissing,
          blockedSecretKeys: uniqueBlocked,
          reason,
        });
        if (isFailClosedGuard) {
          resolvedHooks.push({
            event,
            hookKey: componentKey,
            ...(handler.id === undefined ? {} : { hookId: handler.id }),
            manifestOrder: manifestOrder++,
            needsConfigBlocking: {
              missingKeys: uniqueMissing,
              blockedSecretKeys: uniqueBlocked,
              reason,
              ...(handler.matcher === undefined
                ? {}
                : { matcher: handler.matcher }),
            },
          });
        }
        continue;
      }

      health.push({
        componentType: "hook",
        componentKey,
        state: "ready",
        missingKeys: [],
        blockedSecretKeys: [],
      });
      const resolvedHandler: PluginHookHandlerSpec = {
        ...handler,
        ...(envRes === undefined ? {} : { env: envRes.value }),
      };
      readyList.push(resolvedHandler);
      resolvedHooks.push({
        event,
        hookKey: componentKey,
        ...(resolvedHandler.id === undefined
          ? {}
          : { hookId: resolvedHandler.id }),
        manifestOrder: manifestOrder++,
        handler: resolvedHandler,
      });
    }

    if (readyList.length > 0) {
      ready[event] = readyList;
    }
  }

  return {
    readyHooks: ready,
    resolvedHooks,
    health,
    usedSecrets,
  };
}

/**
 * Interpolate only non-secret `${config.<key>}` placeholders inside an MCP
 * Server's transport so transport-identity changes (`type`, `url`, `command`)
 * remain detectable even when secret inheritance is blocked (`needs-config`).
 */
export function resolvePluginMcpTransportTemplate(
  server: LoadedPluginMcpServer,
  configValues: ReadonlyMap<string, ConfigFieldValue>
): McpServerTransport {
  const ctx: PlaceholderResolutionContext = {
    configValues,
    secretValues: new Map(),
    blockedSecretKeys: new Set(),
  };
  if (server.transport.type === "stdio") {
    return {
      type: "stdio",
      command: server.transport.command,
      args: server.transport.args.map(
        (arg) => interpolateString(arg, ctx).value
      ),
      env: interpolateRecord(server.transport.env, ctx).value,
      ...(server.transport.cwd === undefined
        ? {}
        : { cwd: server.transport.cwd }),
    };
  }
  return {
    type: server.transport.type,
    url: interpolateString(server.transport.url, ctx).value,
    headers: interpolateRecord(server.transport.headers, ctx).value,
  };
}

/**
 * Compute a deterministic fingerprint of one Plugin's effective resolved
 * configuration and secrets so `McpHost` can isolate connections cleanly.
 */
export function computeEffectiveConfigFingerprint(input: {
  readonly canonicalId: string;
  readonly configValues: ReadonlyMap<string, ConfigFieldValue>;
  readonly secretValues: ReadonlyMap<string, string>;
  readonly readyMcpServers: readonly LoadedPluginMcpServer[];
}): string {
  const sortedConfig = [...input.configValues.entries()].toSorted(([a], [b]) =>
    a.localeCompare(b)
  );
  const sortedSecrets = [...input.secretValues.entries()].toSorted(([a], [b]) =>
    a.localeCompare(b)
  );
  const transports = input.readyMcpServers
    .map((s) => ({ serverKey: s.serverKey, transport: s.transport }))
    .toSorted((a, b) => a.serverKey.localeCompare(b.serverKey));

  return createHash("sha256")
    .update(
      JSON.stringify({
        canonicalId: input.canonicalId,
        config: sortedConfig,
        secrets: sortedSecrets,
        transports,
      })
    )
    .digest("hex");
}
