import { AuthorizationServerMismatchError } from "@ai-sdk/mcp";
import type { CallToolResult, MCPTransport } from "@ai-sdk/mcp";
import type { McpServerStatus } from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import { logger } from "@workspace/shared/logger";

import { needsMcpAuthorization, splitMcpToolName } from "./config";
import type {
  McpAuthProvider,
  McpListResourcesResult,
  McpReadResourceResult,
  McpToolDefinition,
} from "./connection";
import { isAuthorizationRequiredError, McpConnection } from "./connection";
import {
  classifyMcpStartupError,
  isSameMcpServerConfig,
  mcpPoolKey,
  resolveMcpRuntimeMeta,
} from "./runtime";
import type { RuntimeMcpServer } from "./runtime";

/** Keep an idle connection briefly so the next Turn reuses the handshake. */
const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;

/** Cache a deterministic startup failure briefly to avoid repeating a bad command every Turn. */
const DEFAULT_FAILURE_RETRY_MS = 60 * 1000;

/** Consecutive deterministic launch failures that open the per-fingerprint circuit breaker. */
const DEFAULT_CIRCUIT_BREAKER_THRESHOLD = 3;

/** Status row reported to settings and capability views. */
export type McpServerState = {
  id: string;
  name: string;
  status: McpServerStatus;
  toolCount: number;
  error?: string;
};

/** Snapshot of one open per-fingerprint MCP circuit breaker for diagnostics. */
export interface McpCircuitBreakerInfo {
  readonly serverId: string;
  readonly name: string;
  readonly configFingerprint: string;
  readonly consecutiveFailures: number;
  readonly error?: string;
}

/** Scope filter passed to `resolveTool`, `hasServer`, and `findServerByName`. */
export type McpServerScope =
  | ReadonlySet<string>
  | { readonly poolKeys: ReadonlySet<string> };

/** Tool snapshot returned when acquiring a lease. */
export type McpServerSnapshot = {
  status: McpServerStatus;
  tools: readonly McpToolDefinition[];
  error?: string;
};

/**
 * One borrowed lease on an MCP Server connection generation.
 *
 * Reference counts stay on the generation entry rather than the server id so a
 * retiring generation waits for every active Turn to release before closing.
 */
export type McpLease = McpServerSnapshot & {
  callTool(
    toolName: string,
    input: unknown,
    options?: { abortSignal?: AbortSignal }
  ): Promise<CallToolResult>;
  readResource?(
    uri: string,
    options?: { abortSignal?: AbortSignal }
  ): Promise<McpReadResourceResult>;
  listResources?(options?: {
    abortSignal?: AbortSignal;
  }): Promise<McpListResourcesResult>;
  /** Release one `acquire` hold. Safe to call more than once. */
  release(): void;
};

/** Result of `authorize()`: either connected or waiting on browser OAuth. */
export type McpAuthorizeResult = {
  status: McpServerStatus;
  toolCount: number;
  error?: string;
  /** Authorization URL captured on 401 when status is `needs-auth`. */
  url?: string;
};

/** Minimal connection seam so tests can inject an in-memory connection handle. */
export interface McpConnectionHandle {
  listTools(): Promise<readonly McpToolDefinition[]>;
  authorizationUrl?(): string | undefined;
  callTool(
    toolName: string,
    input: unknown,
    options?: { abortSignal?: AbortSignal }
  ): Promise<CallToolResult>;
  readResource?(
    uri: string,
    options?: { abortSignal?: AbortSignal }
  ): Promise<McpReadResourceResult>;
  listResources?(options?: {
    abortSignal?: AbortSignal;
  }): Promise<McpListResourcesResult>;
  close(): Promise<void>;
}

export interface McpManagerOptions {
  /** Idle disconnect timeout; defaults to 5 minutes. */
  idleTimeoutMs?: number;
  /** Retry cache window for deterministic failures before circuit open; defaults to 60 seconds. */
  failureRetryMs?: number;
  /** Consecutive deterministic launch failures before opening the circuit breaker; defaults to 3. */
  circuitBreakerThreshold?: number;
  /** Handshake timeout forwarded to `McpConnection`. */
  connectTimeoutMs?: number;
  /** Test seam: replace the live connection factory. */
  createConnection?: (server: RuntimeMcpServer) => McpConnectionHandle;
  /** Test seam: replace the throwaway probe connection factory. */
  createProbeConnection?: (server: RuntimeMcpServer) => McpConnectionHandle;
  /** OAuth provider factory for remote servers; returns undefined outside `oauth`. */
  createAuthProvider?: (
    server: RuntimeMcpServer
  ) => McpAuthProvider | undefined;
  /** Invoked when stored OAuth tokens no longer match the authorization server issuer. */
  onAuthorizationServerMismatch?: (
    serverId: string,
    server: RuntimeMcpServer
  ) => Promise<void> | void;
  /** Optional text redactor applied to connection errors, probe errors, and stdio stderr. */
  redactText?: (text: string) => string;
  /**
   * Optional pre-launch gate run before opening a connection (for example,
   * verifying `managed-copy` Plugin integrity before spawning a local `stdio` process).
   */
  beforeConnect?: (server: RuntimeMcpServer) => Promise<void> | void;
  /** Optional runtime-only factory supplying in-process MCP transports for Built-in Plugins. */
  createInProcessTransport?: (
    server: RuntimeMcpServer
  ) => MCPTransport | undefined;
}

type CircuitBreakerState = {
  readonly serverId: string;
  readonly name: string;
  readonly configFingerprint: string;
  consecutiveFailures: number;
  open: boolean;
  lastError?: string;
};

type Entry = {
  readonly poolKey: string;
  readonly configFingerprint: string;
  server: RuntimeMcpServer;
  connection: McpConnectionHandle;
  status: McpServerStatus;
  tools: readonly McpToolDefinition[];
  error?: string;
  refs: number;
  /** Marked stale by `invalidateServer`: the next `acquire` opens a new generation. */
  stale: boolean;
  /** Replaced by a newer generation or removed: closes when `refs` hits 0. */
  retired: boolean;
  failedAt?: number;
  authorizationUrl?: string;
  idleTimer?: ReturnType<typeof setTimeout>;
  pending?: Promise<McpServerSnapshot>;
};

function authorizationRequiredMessage(serverName: string): string {
  return `MCP server "${serverName}" needs authorization. Open Settings, MCP servers, and authorize it again.`;
}

function matchesScope(
  entry: Entry,
  scope: McpServerScope | undefined
): boolean {
  if (scope === undefined) {
    return true;
  }
  if ("poolKeys" in scope) {
    return scope.poolKeys.has(entry.poolKey);
  }
  return scope.has(entry.server.id);
}

async function closeQuietly(
  connection: McpConnectionHandle,
  serverName: string,
  redactText?: (text: string) => string
): Promise<void> {
  try {
    await connection.close();
  } catch (error) {
    const msg = getErrorMessage(error) ?? String(error);
    logger.warn(
      `[mcp] failed to close server "${serverName}": ${
        redactText ? redactText(msg) : msg
      }`
    );
  }
}

/**
 * The process-level MCP connection manager.
 *
 * Every MCP Server (`host`, `registry`, `plugin`) pools under the single key
 * `(canonicalServerId, effectiveConfigFingerprint)`:
 *
 * - sessions with identical effective configuration share one connection;
 * - sessions with different tokens, headers, endpoints, or environments stay strictly isolated;
 * - transient timeouts mark `degraded` and retry automatically on the next Turn;
 * - three consecutive deterministic launch failures open a per-fingerprint `circuit-open`
 *   breaker without mutating `enabled` or affecting other fingerprints;
 * - config edits (new fingerprint), manual retry, OAuth re-auth, reload/upgrade/rollback
 *   (`invalidateServer` / `removeServer`), or host restart reset the breaker cleanly.
 */
export class McpManager {
  readonly #entries = new Map<string, Entry>();
  readonly #retired = new Set<Entry>();
  readonly #breakers = new Map<string, CircuitBreakerState>();
  readonly #createConnection: (server: RuntimeMcpServer) => McpConnectionHandle;
  readonly #createProbeConnection: (
    server: RuntimeMcpServer
  ) => McpConnectionHandle;
  readonly #createAuthProvider?: (
    server: RuntimeMcpServer
  ) => McpAuthProvider | undefined;
  readonly #onAuthorizationServerMismatch?: (
    serverId: string,
    server: RuntimeMcpServer
  ) => Promise<void> | void;
  readonly #redactText?: (text: string) => string;
  readonly #beforeConnect?: (server: RuntimeMcpServer) => Promise<void> | void;
  readonly #idleTimeoutMs: number;
  readonly #failureRetryMs: number;
  readonly #circuitBreakerThreshold: number;
  #closed = false;

  constructor(options: McpManagerOptions = {}) {
    this.#idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.#failureRetryMs = options.failureRetryMs ?? DEFAULT_FAILURE_RETRY_MS;
    this.#circuitBreakerThreshold = Math.max(
      1,
      options.circuitBreakerThreshold ?? DEFAULT_CIRCUIT_BREAKER_THRESHOLD
    );
    this.#createAuthProvider = options.createAuthProvider;
    this.#onAuthorizationServerMismatch = options.onAuthorizationServerMismatch;
    this.#redactText = options.redactText;
    this.#beforeConnect = options.beforeConnect;
    this.#createConnection =
      options.createConnection ??
      ((server) =>
        new McpConnection(server, {
          connectTimeoutMs: options.connectTimeoutMs,
          authProvider: this.#createAuthProvider?.(server),
          inProcessTransport: options.createInProcessTransport?.(server),
          ...(this.#redactText === undefined
            ? {}
            : { redactText: this.#redactText }),
        }));
    this.#createProbeConnection =
      options.createProbeConnection ??
      options.createConnection ??
      ((server) =>
        new McpConnection(server, {
          connectTimeoutMs: options.connectTimeoutMs,
          authProvider: this.#createAuthProvider?.(server),
          authorization: "reuse",
          inProcessTransport: options.createInProcessTransport?.(server),
          ...(this.#redactText === undefined
            ? {}
            : { redactText: this.#redactText }),
        }));
  }

  async acquire(server: RuntimeMcpServer): Promise<McpLease> {
    if (this.#closed) {
      return {
        status: "failed",
        tools: [],
        error: "MCP manager is closed",
        callTool: () => Promise.reject(new Error("MCP manager is closed")),
        release: () => {
          // Nothing was borrowed.
        },
      };
    }

    const entry = this.#entry(server);
    entry.refs += 1;
    this.#clearIdle(entry);

    const snapshot = await this.#snapshot(entry);
    return this.#lease(entry, snapshot);
  }

  async authorize(server: RuntimeMcpServer): Promise<McpAuthorizeResult> {
    if (this.#closed) {
      return { status: "failed", toolCount: 0, error: "MCP manager is closed" };
    }

    const poolKey = mcpPoolKey(server);
    this.#breakers.delete(poolKey);
    this.#retireByPoolKey(poolKey);
    const entry = this.#entry(server);
    entry.refs += 1;
    this.#clearIdle(entry);

    try {
      const snapshot = await this.#snapshot(entry);
      return {
        status: snapshot.status,
        toolCount: snapshot.tools.length,
        error: snapshot.error,
        url: entry.authorizationUrl,
      };
    } finally {
      this.#release(entry);
    }
  }

  /**
   * Manually reset circuit-breaker state and retire failed or open slots so the
   * next `acquire` reconnects cleanly.
   */
  retryServer(serverId: string, configFingerprint?: string): void {
    this.#clearBreakers(serverId, configFingerprint);
    for (const entry of this.#matchingEntries(serverId, configFingerprint)) {
      this.#retire(entry);
    }
  }

  /**
   * Reset circuit-breaker state and retire failed/open slots for every server
   * whose id starts with `prefix` (used on Plugin reload, upgrade, and rollback).
   */
  resetServersByPrefix(prefix: string): void {
    for (const [poolKey, breaker] of this.#breakers.entries()) {
      if (breaker.serverId.startsWith(prefix)) {
        this.#breakers.delete(poolKey);
      }
    }
    for (const entry of this.#entries.values()) {
      if (!entry.server.id.startsWith(prefix)) {
        continue;
      }
      if (
        entry.status === "circuit-open" ||
        entry.status === "failed" ||
        entry.status === "degraded"
      ) {
        this.#retire(entry);
      } else {
        entry.failedAt = undefined;
      }
    }
  }

  /**
   * Mark matching server slots stale so the next `acquire` builds a fresh generation,
   * and reset their circuit breakers.
   */
  invalidateServer(
    serverId: string,
    options: { resetStatus?: boolean; configFingerprint?: string } = {}
  ): void {
    this.#clearBreakers(serverId, options.configFingerprint);

    for (const entry of this.#matchingEntries(
      serverId,
      options.configFingerprint
    )) {
      entry.stale = true;
      entry.failedAt = undefined;

      if (options.resetStatus === true) {
        entry.status = "idle";
        entry.tools = [];
        entry.error = undefined;
        entry.authorizationUrl = undefined;
      }
    }
  }

  /**
   * Retire and remove matching server slots (all fingerprints for `serverId`, or
   * one specific `configFingerprint`), resetting their circuit breakers.
   */
  async removeServer(
    serverId: string,
    configFingerprint?: string
  ): Promise<void> {
    this.#clearBreakers(serverId, configFingerprint);
    const matching = this.#matchingEntries(serverId, configFingerprint);
    const idleToClose: Entry[] = [];

    for (const entry of matching) {
      entry.retired = true;
      entry.stale = true;
      this.#clearIdle(entry);
      this.#entries.delete(entry.poolKey);

      if (entry.refs === 0) {
        idleToClose.push(entry);
      } else {
        this.#retired.add(entry);
      }
    }

    await Promise.all(idleToClose.map((entry) => this.#closeEntry(entry)));
  }

  /**
   * Retire and remove every server slot whose `server.id` starts with `prefix`,
   * resetting their circuit breakers.
   */
  async removeServersByPrefix(prefix: string): Promise<void> {
    for (const [poolKey, breaker] of this.#breakers.entries()) {
      if (breaker.serverId.startsWith(prefix)) {
        this.#breakers.delete(poolKey);
      }
    }
    const idleToClose: Entry[] = [];
    for (const entry of this.#entries.values()) {
      if (!entry.server.id.startsWith(prefix)) {
        continue;
      }
      entry.retired = true;
      entry.stale = true;
      this.#clearIdle(entry);
      this.#entries.delete(entry.poolKey);
      if (entry.refs === 0) {
        idleToClose.push(entry);
      } else {
        this.#retired.add(entry);
      }
    }
    await Promise.all(idleToClose.map((entry) => this.#closeEntry(entry)));
  }

  resolveTool(
    fullName: string,
    scope?: McpServerScope
  ): { server: RuntimeMcpServer; definition: McpToolDefinition } | undefined {
    const parsed = splitMcpToolName(fullName);
    if (!parsed) {
      return undefined;
    }

    for (const entry of this.#knownEntries()) {
      if (!matchesScope(entry, scope)) {
        continue;
      }
      if (entry.server.name !== parsed.serverName) {
        continue;
      }

      const definition = entry.tools.find(
        (tool) => tool.name === parsed.toolName
      );
      if (definition) {
        return { server: entry.server, definition };
      }
    }

    return undefined;
  }

  /** Find one active or retiring server matching `(canonicalId, serverKey)` within `scope`. */
  findServerByPlugin(
    canonicalId: string,
    serverKey?: string,
    scope?: McpServerScope
  ): RuntimeMcpServer | undefined {
    for (const entry of this.#knownEntries()) {
      if (!matchesScope(entry, scope)) {
        continue;
      }
      const meta = entry.server.runtime;
      if (meta?.canonicalId !== canonicalId) {
        continue;
      }
      if (serverKey !== undefined && meta.serverKey !== serverKey) {
        continue;
      }
      return entry.server;
    }
    return undefined;
  }

  /** Find one active or retiring server matching `serverName` within `scope`. */
  findServerByName(
    serverName: string,
    scope?: McpServerScope
  ): RuntimeMcpServer | undefined {
    for (const entry of this.#knownEntries()) {
      if (!matchesScope(entry, scope)) {
        continue;
      }
      if (entry.server.name === serverName) {
        return entry.server;
      }
    }
    return undefined;
  }

  hasServer(serverName: string, scope?: McpServerScope): boolean {
    return this.findServerByName(serverName, scope) !== undefined;
  }

  statuses(servers: readonly RuntimeMcpServer[] = []): McpServerState[] {
    return servers.map((server) => {
      const poolKey = mcpPoolKey(server);
      const entry = this.#entries.get(poolKey);
      if (entry !== undefined) {
        return {
          id: server.id,
          name: server.name,
          status: entry.status,
          toolCount: entry.tools.length,
          error: entry.error,
        };
      }
      const breaker = this.#breakers.get(poolKey);
      if (breaker?.open) {
        return {
          id: server.id,
          name: server.name,
          status: "circuit-open",
          toolCount: 0,
          error: breaker.lastError,
        };
      }
      return {
        id: server.id,
        name: server.name,
        status: "idle",
        toolCount: 0,
        error: undefined,
      };
    });
  }

  /** Return every currently open per-fingerprint circuit breaker across all scopes. */
  listOpenCircuitBreakers(): McpCircuitBreakerInfo[] {
    const open: McpCircuitBreakerInfo[] = [];
    for (const breaker of this.#breakers.values()) {
      if (!breaker.open) {
        continue;
      }
      open.push({
        serverId: breaker.serverId,
        name: breaker.name,
        configFingerprint: breaker.configFingerprint,
        consecutiveFailures: breaker.consecutiveFailures,
        ...(breaker.lastError === undefined
          ? {}
          : { error: breaker.lastError }),
      });
    }
    return open;
  }

  async test(
    server: RuntimeMcpServer
  ): Promise<{ ok: boolean; toolCount: number; error?: string }> {
    try {
      await this.#beforeConnect?.(server);
    } catch (error) {
      const raw = getErrorMessage(error);
      return {
        ok: false,
        toolCount: 0,
        error:
          raw !== undefined && this.#redactText ? this.#redactText(raw) : raw,
      };
    }

    const connection = this.#createProbeConnection(server);

    try {
      const tools = await connection.listTools();
      return { ok: true, toolCount: tools.length };
    } catch (error) {
      const raw = getErrorMessage(error);
      return {
        ok: false,
        toolCount: 0,
        error:
          raw !== undefined && this.#redactText ? this.#redactText(raw) : raw,
      };
    } finally {
      await closeQuietly(connection, server.name, this.#redactText);
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    const entries = [...this.#knownEntries()];
    this.#entries.clear();
    this.#retired.clear();
    this.#breakers.clear();

    await Promise.all(entries.map((entry) => this.#closeEntry(entry)));
  }

  #matchingEntries(serverId: string, configFingerprint?: string): Entry[] {
    const matches: Entry[] = [];
    for (const entry of this.#entries.values()) {
      if (entry.server.id !== serverId) {
        continue;
      }
      if (
        configFingerprint !== undefined &&
        entry.configFingerprint !== configFingerprint
      ) {
        continue;
      }
      matches.push(entry);
    }
    return matches;
  }

  #clearBreakers(serverId: string, configFingerprint?: string): void {
    for (const [poolKey, breaker] of this.#breakers.entries()) {
      if (breaker.serverId !== serverId) {
        continue;
      }
      if (
        configFingerprint !== undefined &&
        breaker.configFingerprint !== configFingerprint
      ) {
        continue;
      }
      this.#breakers.delete(poolKey);
    }
  }

  #retireByPoolKey(poolKey: string): void {
    const existing = this.#entries.get(poolKey);
    if (existing !== undefined) {
      this.#retire(existing);
    }
  }

  #lease(entry: Entry, snapshot: McpServerSnapshot): McpLease {
    let released = false;

    return {
      status: snapshot.status,
      tools: snapshot.tools,
      error: snapshot.error,
      callTool: async (toolName, input, options) => {
        if (entry.status === "needs-auth") {
          throw new Error(authorizationRequiredMessage(entry.server.name));
        }
        if (entry.status !== "ready") {
          throw new Error(`MCP server "${entry.server.name}" is not connected`);
        }

        try {
          return await entry.connection.callTool(toolName, input, options);
        } catch (error) {
          if (error instanceof AuthorizationServerMismatchError) {
            await this.#onAuthorizationServerMismatch?.(
              entry.server.id,
              entry.server
            );
            this.#enterNeedsAuth(entry);
            throw new Error(authorizationRequiredMessage(entry.server.name), {
              cause: error,
            });
          }

          if (
            needsMcpAuthorization(entry.server) &&
            isAuthorizationRequiredError(error)
          ) {
            this.#enterNeedsAuth(entry);
            throw new Error(authorizationRequiredMessage(entry.server.name), {
              cause: error,
            });
          }
          throw error;
        }
      },
      readResource: async (uri, options) => {
        if (entry.status !== "ready") {
          throw new Error(`MCP server "${entry.server.name}" is not connected`);
        }
        if (!entry.connection.readResource) {
          throw new Error(
            `MCP server "${entry.server.name}" does not support readResource`
          );
        }
        return await entry.connection.readResource(uri, options);
      },
      listResources: async (options) => {
        if (entry.status !== "ready") {
          throw new Error(`MCP server "${entry.server.name}" is not connected`);
        }
        if (!entry.connection.listResources) {
          throw new Error(
            `MCP server "${entry.server.name}" does not support listResources`
          );
        }
        return await entry.connection.listResources(options);
      },
      release: () => {
        if (released) {
          return;
        }
        released = true;
        this.#release(entry);
      },
    };
  }

  async #snapshot(entry: Entry): Promise<McpServerSnapshot> {
    const breaker = this.#breakers.get(entry.poolKey);
    if (breaker?.open) {
      entry.status = "circuit-open";
      entry.tools = [];
      entry.error = breaker.lastError;
      return { status: "circuit-open", tools: [], error: entry.error };
    }

    if (entry.status === "ready") {
      return { status: "ready", tools: entry.tools };
    }

    if (entry.status === "connecting" && entry.pending) {
      return await entry.pending;
    }

    if (entry.status === "needs-auth") {
      return { status: "needs-auth", tools: [], error: undefined };
    }

    if (entry.status === "failed" && this.#withinFailureWindow(entry)) {
      return { status: "failed", tools: [], error: entry.error };
    }

    entry.status = "connecting";
    entry.pending = this.#connect(entry);
    try {
      return await entry.pending;
    } finally {
      entry.pending = undefined;
    }
  }

  async #connect(entry: Entry): Promise<McpServerSnapshot> {
    try {
      await this.#beforeConnect?.(entry.server);
      const tools = await entry.connection.listTools();
      this.#breakers.delete(entry.poolKey);
      entry.tools = tools;
      entry.status = "ready";
      entry.error = undefined;
      entry.failedAt = undefined;
      return { status: "ready", tools };
    } catch (error) {
      if (error instanceof AuthorizationServerMismatchError) {
        this.#breakers.delete(entry.poolKey);
        await this.#onAuthorizationServerMismatch?.(
          entry.server.id,
          entry.server
        );
        this.#enterNeedsAuth(entry);
        await closeQuietly(
          entry.connection,
          entry.server.name,
          this.#redactText
        );
        return { status: "needs-auth", tools: [], error: undefined };
      }

      if (
        needsMcpAuthorization(entry.server) &&
        isAuthorizationRequiredError(error)
      ) {
        this.#breakers.delete(entry.poolKey);
        this.#enterNeedsAuth(entry);
        await closeQuietly(
          entry.connection,
          entry.server.name,
          this.#redactText
        );
        return { status: "needs-auth", tools: [], error: undefined };
      }

      const rawError = getErrorMessage(error);
      const redactedError =
        rawError !== undefined && this.#redactText
          ? this.#redactText(rawError)
          : rawError;
      const failureKind = classifyMcpStartupError(error);

      if (failureKind === "transient") {
        entry.status = "degraded";
        entry.failedAt = undefined;
        entry.error = redactedError;
        logger.warn(
          `[mcp] server "${entry.server.name}" degraded on transient error: ${entry.error}`
        );
        await closeQuietly(
          entry.connection,
          entry.server.name,
          this.#redactText
        );
        return { status: "degraded", tools: [], error: entry.error };
      }

      const breaker = this.#breakers.get(entry.poolKey) ?? {
        serverId: entry.server.id,
        name: entry.server.name,
        configFingerprint: entry.configFingerprint,
        consecutiveFailures: 0,
        open: false,
      };
      breaker.consecutiveFailures += 1;
      breaker.lastError = redactedError;
      if (breaker.consecutiveFailures >= this.#circuitBreakerThreshold) {
        breaker.open = true;
      }
      this.#breakers.set(entry.poolKey, breaker);

      entry.status = breaker.open ? "circuit-open" : "failed";
      entry.failedAt = Date.now();
      entry.error = redactedError;
      logger.warn(
        breaker.open
          ? `[mcp] server "${entry.server.name}" circuit breaker opened after ${breaker.consecutiveFailures} deterministic failure(s): ${entry.error}`
          : `[mcp] server "${entry.server.name}" failed to start: ${entry.error}`
      );
      await closeQuietly(entry.connection, entry.server.name, this.#redactText);
      return { status: entry.status, tools: [], error: entry.error };
    }
  }

  #enterNeedsAuth(entry: Entry): void {
    entry.authorizationUrl = entry.connection.authorizationUrl?.();
    entry.status = "needs-auth";
    entry.error = undefined;
    logger.info(`[mcp] server "${entry.server.name}" needs authorization`);
  }

  #release(entry: Entry): void {
    entry.refs = Math.max(0, entry.refs - 1);
    if (entry.refs > 0) {
      return;
    }

    if (entry.retired) {
      void this.#closeEntry(entry);
      return;
    }

    this.#scheduleIdle(entry);
  }

  #entry(server: RuntimeMcpServer): Entry {
    const meta = resolveMcpRuntimeMeta(server);
    const poolKey = mcpPoolKey(server);
    const existing = this.#entries.get(poolKey);
    if (existing) {
      if (!existing.stale && isSameMcpServerConfig(existing.server, server)) {
        return existing;
      }
      this.#retire(existing);
    }

    const entry: Entry = {
      poolKey,
      configFingerprint: meta.configFingerprint,
      server,
      connection: this.#createConnection(server),
      status: "idle",
      tools: [],
      refs: 0,
      stale: false,
      retired: false,
    };
    this.#entries.set(poolKey, entry);
    return entry;
  }

  #retire(entry: Entry): void {
    entry.retired = true;
    entry.stale = true;
    this.#clearIdle(entry);
    if (this.#entries.get(entry.poolKey) === entry) {
      this.#entries.delete(entry.poolKey);
    }

    if (entry.refs === 0) {
      void this.#closeEntry(entry);
      return;
    }

    this.#retired.add(entry);
  }

  #knownEntries(): Entry[] {
    return [...this.#entries.values(), ...this.#retired];
  }

  #withinFailureWindow(entry: Entry): boolean {
    return (
      entry.failedAt !== undefined &&
      Date.now() - entry.failedAt < this.#failureRetryMs
    );
  }

  #scheduleIdle(entry: Entry): void {
    this.#clearIdle(entry);
    const timer = setTimeout(() => {
      if (entry.refs > 0) {
        return;
      }
      void this.#closeEntry(entry);
    }, this.#idleTimeoutMs);
    timer.unref?.();
    entry.idleTimer = timer;
  }

  #clearIdle(entry: Entry): void {
    if (entry.idleTimer !== undefined) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = undefined;
    }
  }

  async #closeEntry(entry: Entry): Promise<void> {
    this.#clearIdle(entry);
    if (this.#entries.get(entry.poolKey) === entry) {
      this.#entries.delete(entry.poolKey);
    }
    this.#retired.delete(entry);
    await closeQuietly(entry.connection, entry.server.name, this.#redactText);
  }
}
