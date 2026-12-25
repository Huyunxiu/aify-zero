import {
  completeMcpAuthorization,
  McpAuthorizationFlows,
  McpManager,
} from "@workspace/agent";
import type {
  McpAuthorizeResult,
  McpConnectionHandle,
  McpServerConfig,
  McpServerState,
} from "@workspace/agent";
import type { BotMcpConfig } from "@workspace/agent-client";
import { findMcpServerProblems, mcpAuthType } from "@workspace/agent/mcp";
import type { McpServerProblem } from "@workspace/agent/mcp";
import type { Database } from "@workspace/db";

import { ApiError } from "../errors";
import { pluginMcpServerIdPrefix } from "../plugin/mcp-server-id";
import { SqliteMcpCredentialStore } from "./credentials";
import { selectInheritedGlobalMcpServers } from "./effective";
import { createMcpAuthProviderFactory } from "./oauth";
import { handleMcpAuthorizationCallback } from "./oauth-callback";
import type { McpAuthorizationCallbackResult } from "./oauth-callback";

/** Server connection state combined with persisted OAuth token presence. */
export type McpServerStatusWithAuth = McpServerState & {
  readonly authorized: boolean;
};

/**
 * The server-side owner of MCP Servers, in both the global and the Bot-private scope.
 *
 * It owns the credential store, the pending Authorization flows, the process-level
 * connection manager, and the one rule that turns a configuration change into
 * stored-token and connection changes. Callers hand it a snapshot; they never
 * sequence credentials, flows, and connections themselves.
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
   * Both snapshots must be the resolved configuration, in the form that a session passes
   * to `McpManager.acquire`. The environment of a stdio server is part of its identity,
   * so an unresolved snapshot hides the change that makes a connection stale.
   *
   * Removed servers lose their tokens and their connection; disabled servers lose
   * their connection but keep their tokens; changed servers lose their tokens when
   * the token can no longer address the same resource, and are marked for a new
   * connection; unchanged servers are left alone.
   */
  reconcile(
    previous: readonly McpServerConfig[],
    next: readonly McpServerConfig[]
  ): Promise<void>;
  /** One row per configured server: runtime status, tool count, and token presence. */
  statusesWithAuth(
    servers: readonly McpServerConfig[]
  ): Promise<McpServerStatusWithAuth[]>;
  /** Test connecting once without mutating existing connections. */
  test(
    server: McpServerConfig
  ): Promise<{ ok: boolean; toolCount: number; error?: string }>;
  /** Initiate authorization and return either `ready` or an authorization URL. */
  authorize(server: McpServerConfig): Promise<McpAuthorizeResult>;
  /** Revoke authorization: clear stored tokens, forget pending flows, and reset status. */
  revoke(server: McpServerConfig): Promise<void>;
  /** Remove stored authorization and pending flows for every server of one Plugin install. */
  forgetPlugin(installId: string): Promise<void>;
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
  /** Opens one MCP connection; the default uses the real transport. */
  readonly createConnection?: (server: McpServerConfig) => McpConnectionHandle;
  /** Optional pending-authorization registry; tests inject one to inspect cleanup. */
  readonly flows?: McpAuthorizationFlows;
  /** Optional text redactor applied to MCP startup errors, probe errors, and stdio stderr. */
  readonly redactText?: (text: string) => string;
}

/** Whether stored tokens still address the resource the next configuration names. */
function keepsCredentials(
  previous: McpServerConfig,
  next: McpServerConfig
): boolean {
  if (mcpAuthType(previous) !== "oauth" || mcpAuthType(next) !== "oauth") {
    // A static-credential server never keeps a token; a switch to or from static
    // credentials is an auth-mode change.
    return false;
  }

  if (
    previous.transport.type !== next.transport.type ||
    previous.transport.type === "stdio" ||
    next.transport.type === "stdio"
  ) {
    // stdio carries no Authorization Token; two remote transports are the same
    // resource only when they name the same URL.
    return false;
  }

  return previous.transport.url === next.transport.url;
}

/**
 * Whether two snapshots describe the same server configuration.
 *
 * `McpManager` compares a configuration the same way when it retires a connection. No
 * shared comparator is exported today, so the two copies stay separate.
 */
function sameConfig(a: McpServerConfig, b: McpServerConfig): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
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
  const flows = options.flows ?? new McpAuthorizationFlows();

  /** Drop every trace of a server's authorization: stored tokens and pending flows. */
  const forgetCredentials = async (serverId: string): Promise<void> => {
    await credentials.deleteAll(serverId);
    flows.forget(serverId);
  };

  const oauth = createMcpAuthProviderFactory({ store: credentials, flows });
  const manager = new McpManager({
    ...(options.createConnection === undefined
      ? {}
      : { createConnection: options.createConnection }),
    createAuthProvider: (server) => oauth.createAuthProvider(server),
    onAuthorizationServerMismatch: (serverId) => forgetCredentials(serverId),
    ...(options.redactText === undefined
      ? {}
      : { redactText: options.redactText }),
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

  const reconcile: McpHost["reconcile"] = async (previous, next) => {
    const nextById = new Map(next.map((server) => [server.id, server]));

    for (const before of previous) {
      const after = nextById.get(before.id);

      if (after === undefined) {
        await forgetCredentials(before.id);
        await manager.removeServer(before.id);
        continue;
      }

      if (!keepsCredentials(before, after)) {
        await forgetCredentials(before.id);
      }

      if (!after.enabled) {
        // A disabled server runs nothing; keep its tokens so re-enabling it does
        // not ask the user to authorize again.
        await manager.removeServer(before.id);
        continue;
      }

      if (!sameConfig(before, after)) {
        manager.invalidateServer(before.id);
      }
    }
  };

  const statusesWithAuth: McpHost["statusesWithAuth"] = async (servers) => {
    const rows = manager.statuses(servers);
    return await Promise.all(
      rows.map(async (row) => ({
        ...row,
        authorized: await credentials.hasTokens(row.id),
      }))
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
      await forgetCredentials(server.id);
      manager.invalidateServer(server.id, { resetStatus: true });
    },
    forgetPlugin: async (installId) => {
      const serverIds = await credentials.deleteByServerIdPrefix(
        pluginMcpServerIdPrefix(installId)
      );
      for (const serverId of serverIds) {
        flows.forget(serverId);
      }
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
