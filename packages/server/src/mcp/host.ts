import type { MCPTransport } from "@ai-sdk/mcp";
import {
  completeMcpAuthorization,
  hasMcpTransportIdentityChanged,
  installMcpServerIdentityPrefix,
  isSameMcpServerConfig,
  McpAuthorizationFlows,
  mcpCredentialResourceKey,
  mcpCredentialScope,
  McpManager,
  resolveMcpRuntimeMeta,
} from "@workspace/agent";
import type {
  McpAuthorizeResult,
  McpCircuitBreakerInfo,
  McpConnectionHandle,
  McpCredentialScopeRef,
  McpServerConfig,
  McpServerState,
  RuntimeMcpServer,
} from "@workspace/agent";
import type { BotMcpConfig } from "@workspace/agent-client";
import { findMcpServerProblems, mcpAuthType } from "@workspace/agent/mcp";
import type { McpServerProblem } from "@workspace/agent/mcp";
import type { Database } from "@workspace/db";

import { ApiError } from "../errors";
import { pluginMcpServerIdPrefix } from "../plugin/mcp-server-id";
import { createAllowRuleRepository } from "../storage/allow-rule.repository";
import type { AllowRuleRepository } from "../storage/allow-rule.repository";
import { SqliteMcpCredentialStore } from "./credentials";
import type { McpCredentialSlot } from "./credentials";
import { selectInheritedGlobalMcpServers } from "./effective";
import { createMcpAuthProviderFactory } from "./oauth";
import { handleMcpAuthorizationCallback } from "./oauth-callback";
import type { McpAuthorizationCallbackResult } from "./oauth-callback";

/** Server connection state combined with persisted OAuth token presence. */
export type McpServerStatusWithAuth = McpServerState & {
  readonly authorized: boolean;
};

/** Optional scope restriction when reconciling Bot- or Project-scoped plugin config edits. */
export interface McpReconcileOptions {
  readonly scopeFilter?: {
    readonly scope: "bot" | "project";
    readonly scopeId: string;
  };
}

/**
 * The server-side owner of MCP Servers across host and Plugin scopes (ADR 0047, ADR 0089).
 *
 * It owns the scoped credential store, pending Authorization flows, the process-level
 * fingerprint-pooled connection manager, and the single reconciliation rule that turns
 * configuration changes into credential, connection, circuit-breaker, and Allow Rule updates.
 */
export interface McpHost {
  /** The agent-facing connection manager, used at session assembly and by approval rules. */
  readonly manager: McpManager;
  /**
   * Reject a configuration whose servers collide across scopes.
   *
   * Ids are unique across global servers and every listed Bot; names are unique only
   * inside one Bot's effective set (inherited globals plus its private servers).
   */
  assertUnique(input: {
    readonly globalServers: readonly McpServerConfig[];
    readonly bots: readonly BotMcpConfig[];
  }): void;
  /**
   * Apply one change from a previous configuration snapshot to the next.
   *
   * Removed servers lose their tokens, connections, and bound Allow Rules; disabled
   * servers lose connections while keeping tokens; transport identity changes
   * (`transport.type`, remote `url`, or stdio `command`) invalidate bound Allow Rules
   * atomically in SQLite; changed configs retire stale fingerprint slots and reset breakers.
   */
  reconcile(
    previous: readonly RuntimeMcpServer[],
    next: readonly RuntimeMcpServer[],
    options?: McpReconcileOptions
  ): Promise<void>;
  /** One row per configured server: runtime status, tool count, and token presence. */
  statusesWithAuth(
    servers: readonly RuntimeMcpServer[]
  ): Promise<McpServerStatusWithAuth[]>;
  /** Test connecting once without mutating existing connections. */
  test(
    server: RuntimeMcpServer
  ): Promise<{ ok: boolean; toolCount: number; error?: string }>;
  /** Initiate authorization and return either `ready` or an authorization URL. */
  authorize(server: RuntimeMcpServer): Promise<McpAuthorizeResult>;
  /** Revoke authorization: clear stored tokens, forget pending flows, and reset status. */
  revoke(server: RuntimeMcpServer): Promise<void>;
  /** Manually reset circuit-breaker state and retire failed slots so the next Turn reconnects. */
  retry(serverId: string, configFingerprint?: string): void;
  /** Reset all per-fingerprint circuit breakers owned by one Plugin (on reload, upgrade, or rollback). */
  resetPluginBreakers(installId: string): void;
  /** Return every open per-fingerprint circuit breaker across all scopes. */
  listOpenCircuitBreakers(): McpCircuitBreakerInfo[];
  /** Remove stored credentials, connections, pending flows, and Allow Rules for one uninstalled Plugin. */
  forgetPlugin(installId: string): Promise<void>;
  /** Cascade-delete OAuth credentials scoped to a deleted Bot or Project. */
  deleteScopeCredentials(
    scope: McpCredentialScopeRef["scope"],
    scopeId: string
  ): Promise<void>;
  /** Bind the loopback callback URL once the listening port is known. */
  setRedirectUrl(url: string): void;
  /** Complete an authorization from the loopback callback (ADR-0003). */
  handleAuthorizationCallback(params: {
    code?: string;
    state?: string;
    issuer?: string;
  }): Promise<McpAuthorizationCallbackResult>;
  /** Close every connection. */
  close(): Promise<void>;
}

/** Options for creating one isolated MCP host bound to an explicit database handle. */
export interface CreateMcpHostOptions {
  readonly db: Database;
  /** Optional shared AllowRuleRepository; defaults to one bound to `db`. */
  readonly allowRules?: AllowRuleRepository;
  /** Opens one MCP connection; the default uses the real transport. */
  readonly createConnection?: (server: RuntimeMcpServer) => McpConnectionHandle;
  /** Optional pending-authorization registry; tests inject one to inspect cleanup. */
  readonly flows?: McpAuthorizationFlows;
  /** Optional text redactor applied to MCP startup errors, probe errors, and stdio stderr. */
  readonly redactText?: (text: string) => string;
  /** Optional pre-launch gate (for example, `managed-copy` Plugin integrity verification). */
  readonly beforeConnect?: (server: RuntimeMcpServer) => Promise<void> | void;
  /** Optional runtime-only factory supplying in-process MCP transports for Built-in Plugins. */
  readonly createInProcessTransport?: (
    server: RuntimeMcpServer
  ) => MCPTransport | undefined;
}

/** Whether stored tokens still address the resource the next configuration names. */
function keepsCredentials(
  previous: RuntimeMcpServer,
  next: RuntimeMcpServer
): boolean {
  if (mcpAuthType(previous) !== "oauth" || mcpAuthType(next) !== "oauth") {
    return false;
  }

  if (
    previous.transport.type !== next.transport.type ||
    previous.transport.type === "stdio" ||
    next.transport.type === "stdio"
  ) {
    return false;
  }

  return previous.transport.url === next.transport.url;
}

function credentialSlotOf(server: RuntimeMcpServer): McpCredentialSlot {
  const scopeRef = mcpCredentialScope(server);
  return {
    scope: scopeRef.scope,
    scopeId: scopeRef.scopeId,
    resourceKey: mcpCredentialResourceKey(server),
  };
}

/** Translate one configuration collision into the API error callers already expect. */
function duplicateError(problem: McpServerProblem): ApiError {
  return new ApiError("MCP_SERVER_DUPLICATE", {
    data: {
      kind: problem.kind,
      value: problem.kind === "duplicate-id" ? problem.id : problem.name,
    },
  });
}

/** Reject overlapping ids or names inside one server list. */
function assertUniqueServers(servers: readonly McpServerConfig[]): void {
  const [problem] = findMcpServerProblems(servers);
  if (problem !== undefined) {
    throw duplicateError(problem);
  }
}

/** Create an isolated MCP host bound to an explicit database handle (ADR-0001, ADR-0047). */
export function createMcpHost(options: CreateMcpHostOptions): McpHost {
  const credentials = new SqliteMcpCredentialStore(options.db);
  const allowRules =
    options.allowRules ?? createAllowRuleRepository(options.db);
  const flows = options.flows ?? new McpAuthorizationFlows();

  /** Drop stored credentials and pending flows for one server (optionally scoped to one slot). */
  const forgetCredentials = async (
    serverId: string,
    slot?: McpCredentialSlot
  ): Promise<void> => {
    await credentials.deleteAll(serverId, slot);
    flows.forget(serverId);
  };

  const oauth = createMcpAuthProviderFactory({ store: credentials, flows });
  const manager = new McpManager({
    ...(options.createConnection === undefined
      ? {}
      : { createConnection: options.createConnection }),
    createAuthProvider: (server) => oauth.createAuthProvider(server),
    onAuthorizationServerMismatch: (serverId, server) =>
      forgetCredentials(serverId, credentialSlotOf(server)),
    ...(options.redactText === undefined
      ? {}
      : { redactText: options.redactText }),
    ...(options.beforeConnect === undefined
      ? {}
      : { beforeConnect: options.beforeConnect }),
    ...(options.createInProcessTransport === undefined
      ? {}
      : { createInProcessTransport: options.createInProcessTransport }),
  });

  const assertUnique: McpHost["assertUnique"] = ({ globalServers, bots }) => {
    assertUniqueServers(globalServers);

    const seenIds = new Set(globalServers.map((server) => server.id));

    for (const botMcp of bots) {
      for (const server of botMcp.servers) {
        if (seenIds.has(server.id)) {
          throw duplicateError({ kind: "duplicate-id", id: server.id });
        }
        seenIds.add(server.id);
      }

      const inherited = selectInheritedGlobalMcpServers(botMcp, globalServers);
      assertUniqueServers([...inherited, ...botMcp.servers]);
    }
  };

  const reconcile: McpHost["reconcile"] = async (
    previous,
    next,
    reconcileOptions
  ) => {
    const nextById = new Map(next.map((server) => [server.id, server]));
    const scopeFilter = reconcileOptions?.scopeFilter;

    for (const before of previous) {
      const after = nextById.get(before.id);
      const beforeMeta = resolveMcpRuntimeMeta(before);

      const targetFingerprint =
        scopeFilter === undefined ? undefined : beforeMeta.configFingerprint;

      if (after === undefined) {
        await forgetCredentials(
          before.id,
          scopeFilter === undefined ? undefined : credentialSlotOf(before)
        );
        await manager.removeServer(before.id, targetFingerprint);
        await allowRules.invalidateMcpByIdentity({
          serverIdentity: beforeMeta.serverIdentity,
          ...(beforeMeta.origin === "host"
            ? { hostServerName: before.name }
            : {}),
          ...(scopeFilter === undefined ? {} : { scopeFilter }),
        });
        continue;
      }

      if (hasMcpTransportIdentityChanged(before, after)) {
        await allowRules.invalidateMcpByIdentity({
          serverIdentity: beforeMeta.serverIdentity,
          ...(beforeMeta.origin === "host"
            ? { hostServerName: before.name }
            : {}),
          ...(scopeFilter === undefined ? {} : { scopeFilter }),
        });
      }

      if (!keepsCredentials(before, after)) {
        await forgetCredentials(
          before.id,
          scopeFilter === undefined ? undefined : credentialSlotOf(before)
        );
      }

      if (!after.enabled) {
        // A disabled server runs nothing; keep its tokens so re-enabling it does
        // not ask the user to authorize again.
        await manager.removeServer(before.id, targetFingerprint);
        continue;
      }

      if (!isSameMcpServerConfig(before, after)) {
        await manager.removeServer(before.id, targetFingerprint);
      }
    }
  };

  const statusesWithAuth: McpHost["statusesWithAuth"] = async (servers) => {
    const rows = manager.statuses(servers);
    return await Promise.all(
      rows.map(async (row, index) => {
        const server = servers[index]!;
        return {
          ...row,
          authorized: await credentials.hasTokens(
            row.id,
            credentialSlotOf(server)
          ),
        };
      })
    );
  };

  return {
    manager,
    assertUnique,
    reconcile,
    statusesWithAuth,
    test: async (server) => await manager.test(server),
    authorize: async (server) => await manager.authorize(server),
    revoke: async (server) => {
      const meta = resolveMcpRuntimeMeta(server);
      await forgetCredentials(server.id, credentialSlotOf(server));
      manager.invalidateServer(server.id, {
        resetStatus: true,
        configFingerprint: meta.configFingerprint,
      });
    },
    retry: (serverId, configFingerprint) => {
      manager.retryServer(serverId, configFingerprint);
    },
    resetPluginBreakers: (installId) => {
      manager.resetServersByPrefix(pluginMcpServerIdPrefix(installId));
    },
    listOpenCircuitBreakers: () => manager.listOpenCircuitBreakers(),
    forgetPlugin: async (installId) => {
      const serverIds = await credentials.deleteByServerIdPrefix(
        pluginMcpServerIdPrefix(installId)
      );
      for (const serverId of serverIds) {
        flows.forget(serverId);
      }
      await manager.removeServersByPrefix(pluginMcpServerIdPrefix(installId));
      await allowRules.invalidateMcpByIdentityPrefix(
        installMcpServerIdentityPrefix(installId)
      );
    },
    deleteScopeCredentials: async (scope, scopeId) => {
      await credentials.deleteByScope(scope, scopeId);
    },
    setRedirectUrl: (url) => {
      oauth.setRedirectUrl(url);
    },
    handleAuthorizationCallback: async (params) =>
      await handleMcpAuthorizationCallback(params, {
        flows,
        createProvider: (server) => oauth.createAuthProvider(server),
        complete: completeMcpAuthorization,
        authorize: async (server) => await manager.authorize(server),
      }),
    close: async () => {
      await manager.close();
    },
  };
}
