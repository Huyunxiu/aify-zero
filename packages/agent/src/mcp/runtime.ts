import { createHash } from "node:crypto";

import type {
  CapabilityOrigin,
  CapabilityScopeRef,
} from "@workspace/shared/plugin";

import type { McpServerConfig, McpServerTransport } from "./config";
import { mcpAuthType } from "./config";

/** Capability Origin of an active MCP Server at runtime (ADR 0089, ADR 0091). */
export type McpServerOrigin = CapabilityOrigin;

/** Capability Scope used to isolate stored OAuth Authorization Tokens. */
export type McpCredentialScopeRef = CapabilityScopeRef;

/** Default global OAuth credential scope shared when no Bot or Project override applies. */
export const OPERATOR_CREDENTIAL_SCOPE: McpCredentialScopeRef = {
  scope: "operator",
  scopeId: "operator",
};

/**
 * Explicit runtime attribution and isolation metadata attached to one resolved MCP Server.
 *
 * Persisted settings keep `McpServerConfig` pure; runtime assembly attaches this metadata
 * so `McpManager`, `McpHost`, and `McpApprovalAdapter` share one authority without guessing
 * origin or identity from string prefixes.
 */
export type McpRuntimeMeta = {
  readonly origin: McpServerOrigin;
  readonly serverIdentity: string;
  readonly configFingerprint: string;
  readonly transportDigest: string;
  readonly credentialScope?: McpCredentialScopeRef;
  readonly canonicalId?: string;
  readonly installId?: string;
  readonly serverKey?: string;
  readonly rootPath?: string;
  /** Runtime-only key identifying an in-process MCP transport owned by a Built-in Plugin. */
  readonly inProcessTransportKey?: string;
};

/** One MCP Server handed to `McpHost`, `McpManager`, `McpExtension`, or `McpApprovalAdapter`. */
export type RuntimeMcpServer = McpServerConfig & {
  readonly runtime?: McpRuntimeMeta;
};

/** Stable Allow Rule identity for a host-configured MCP Server. */
export function hostMcpServerIdentity(serverId: string): string {
  return `host:${serverId}`;
}

/** Stable Allow Rule identity for an installed Plugin or standalone Registry MCP Server. */
export function installMcpServerIdentity(
  installId: string,
  serverKey: string
): string {
  return `install:${installId}:${serverKey}`;
}

/** Prefix shared by every Allow Rule identity owned by one Install Record. */
export function installMcpServerIdentityPrefix(installId: string): string {
  return `install:${installId}:`;
}

/** Stable Allow Rule identity for a repo-local Plugin MCP Server under `.aify-zero/plugins.json`. */
export function repoMcpServerIdentity(
  canonicalId: string,
  serverKey: string
): string {
  return `repo:${canonicalId}:${serverKey}`;
}

/**
 * Deterministic digest of the security-relevant transport identity:
 * `(transport.type, url)` for remote servers, or `(transport.type, command)` for stdio.
 *
 * Used both by `McpHost.reconcile` to invalidate bound Allow Rules and by
 * `matchesAllowRule` to reject offline transport swaps.
 */
export function computeMcpTransportDigest(
  transport: McpServerTransport,
  inProcessTransportKey?: string
): string {
  const payload =
    inProcessTransportKey !== undefined
      ? { type: "in-process", key: inProcessTransportKey }
      : transport.type === "stdio"
        ? { type: "stdio", command: transport.command }
        : { type: transport.type, url: transport.url };
  return createHash("sha256")
    .update(JSON.stringify(payload))
    .digest("hex")
    .slice(0, 16);
}

/**
 * Return `true` when `transport.type`, remote `url`, or stdio `command` changed
 * between two snapshots (ADR 0089 §6.2).
 */
export function hasMcpTransportIdentityChanged(
  before: Pick<McpServerConfig, "transport">,
  after: Pick<McpServerConfig, "transport">
): boolean {
  return (
    computeMcpTransportDigest(before.transport) !==
    computeMcpTransportDigest(after.transport)
  );
}

function sortedEntries(
  record: Readonly<Record<string, string>>
): readonly (readonly [string, string])[] {
  return Object.entries(record).toSorted(([a], [b]) => a.localeCompare(b));
}

/**
 * Deterministic fingerprint of one resolved MCP Server's effective connection parameters.
 *
 * Isolates sessions with different tokens, headers, endpoints, commands, args, env, or cwd
 * while letting sessions with identical effective configuration share one connection.
 */
export function computeMcpConfigFingerprint(
  server: McpServerConfig,
  inProcessTransportKey?: string
): string {
  const normalizedTransport =
    inProcessTransportKey !== undefined
      ? { type: "in-process", key: inProcessTransportKey }
      : server.transport.type === "stdio"
        ? {
            type: "stdio",
            command: server.transport.command,
            args: server.transport.args,
            cwd: server.transport.cwd ?? null,
            env: sortedEntries(server.transport.env),
          }
        : {
            type: server.transport.type,
            url: server.transport.url,
            headers: sortedEntries(server.transport.headers),
          };

  return createHash("sha256")
    .update(
      JSON.stringify({
        name: server.name,
        auth: mcpAuthType(server),
        transport: normalizedTransport,
      })
    )
    .digest("hex");
}

/** Compare two runtime MCP server configs ignoring transient `runtime` metadata. */
export function isSameMcpServerConfig(
  a: RuntimeMcpServer,
  b: RuntimeMcpServer
): boolean {
  const { runtime: _a, ...configA } = a;
  const { runtime: _b, ...configB } = b;
  return JSON.stringify(configA) === JSON.stringify(configB);
}

/** Resolve explicit runtime metadata, defaulting plain `McpServerConfig` objects to `host` origin. */
export function resolveMcpRuntimeMeta(
  server: RuntimeMcpServer
): McpRuntimeMeta {
  if (server.runtime !== undefined) {
    return server.runtime;
  }
  return {
    origin: "host",
    serverIdentity: hostMcpServerIdentity(server.id),
    configFingerprint: computeMcpConfigFingerprint(server),
    transportDigest: computeMcpTransportDigest(server.transport),
    credentialScope: OPERATOR_CREDENTIAL_SCOPE,
  };
}

/** Attach explicit host runtime metadata to a resolved host MCP Server. */
export function toHostRuntimeMcpServer(
  server: McpServerConfig,
  credentialScope: McpCredentialScopeRef = OPERATOR_CREDENTIAL_SCOPE
): RuntimeMcpServer {
  return {
    ...server,
    runtime: {
      origin: "host",
      serverIdentity: hostMcpServerIdentity(server.id),
      configFingerprint: computeMcpConfigFingerprint(server),
      transportDigest: computeMcpTransportDigest(server.transport),
      credentialScope,
    },
  };
}

/**
 * Unified connection pool key: `(canonicalServerId, effectiveConfigFingerprint)`.
 *
 * Every MCP Server (`host`, `registry`, `plugin`) uses this single key so identical
 * effective configurations share one process/connection and different tokens or
 * environments stay strictly isolated.
 */
export function mcpPoolKey(server: RuntimeMcpServer): string {
  const meta = resolveMcpRuntimeMeta(server);
  return `${server.id}\u0000${meta.configFingerprint}`;
}

/** Canonical remote resource key for OAuth credential isolation; empty for stdio or in-process. */
export function mcpCredentialResourceKey(server: RuntimeMcpServer): string {
  if (server.runtime?.inProcessTransportKey !== undefined) {
    return "";
  }
  return server.transport.type === "stdio" ? "" : server.transport.url;
}

/** Capability Scope used to read and store OAuth credentials for this server. */
export function mcpCredentialScope(
  server: RuntimeMcpServer
): McpCredentialScopeRef {
  return server.runtime?.credentialScope ?? OPERATOR_CREDENTIAL_SCOPE;
}

const TRANSIENT_ERROR_CODES = new Set([
  "ETIMEDOUT",
  "ECONNRESET",
  "EAI_AGAIN",
  "ENOTFOUND",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
]);

const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 502, 503, 504]);

const TRANSIENT_MESSAGE_PATTERN =
  /timed?\s*out|timeout|network\s+error|fetch\s+failed|socket\s+hang\s+up|econnreset|etimedout|eai_again|temporarily\s+unavailable|service\s+unavailable|bad\s+gateway|gateway\s+timeout|too\s+many\s+requests/iu;

/**
 * Classify an MCP startup error as transient (`degraded`, retries next Turn)
 * or deterministic (counts toward the 3-strike fingerprint circuit breaker).
 */
export function classifyMcpStartupError(
  error: unknown
): "transient" | "deterministic" {
  let current: unknown = error;
  for (
    let depth = 0;
    depth < 5 && current !== undefined && current !== null;
    depth += 1
  ) {
    if (typeof current === "object") {
      const rec = current as {
        name?: unknown;
        code?: unknown;
        statusCode?: unknown;
        status?: unknown;
        message?: unknown;
        cause?: unknown;
      };
      if (rec.name === "TimeoutError" || rec.name === "AbortError") {
        return "transient";
      }
      if (
        typeof rec.code === "string" &&
        TRANSIENT_ERROR_CODES.has(rec.code.toUpperCase())
      ) {
        return "transient";
      }
      const status =
        typeof rec.statusCode === "number"
          ? rec.statusCode
          : typeof rec.status === "number"
            ? rec.status
            : undefined;
      if (status !== undefined && TRANSIENT_HTTP_STATUSES.has(status)) {
        return "transient";
      }
      if (
        typeof rec.message === "string" &&
        TRANSIENT_MESSAGE_PATTERN.test(rec.message)
      ) {
        return "transient";
      }
      current = rec.cause;
      continue;
    }
    if (
      typeof current === "string" &&
      TRANSIENT_MESSAGE_PATTERN.test(current)
    ) {
      return "transient";
    }
    break;
  }
  return "deterministic";
}
