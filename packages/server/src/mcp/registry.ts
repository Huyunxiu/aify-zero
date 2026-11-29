import {
  completeMcpAuthorization,
  McpAuthorizationFlows,
  McpManager,
} from "@workspace/agent";
import type {
  McpOAuthProvider,
  McpServerConfig,
  McpServerState,
} from "@workspace/agent";
import type { Database } from "@workspace/db";

import { SqliteMcpCredentialStore } from "./credentials";
import { dropStaleMcpCredentials } from "./credentials-cleanup";
import { createMcpAuthProviderFactory } from "./oauth";
import { handleMcpAuthorizationCallback } from "./oauth-callback";
import type { McpAuthorizationCallbackResult } from "./oauth-callback";

/** Server connection state combined with persisted OAuth token presence. */
export type McpServerStatusWithAuth = McpServerState & {
  readonly authorized: boolean;
};

/** Instance-scoped MCP connection manager, credential store, and OAuth flows (ADR 0001). */
export interface McpRuntime {
  readonly credentials: SqliteMcpCredentialStore;
  readonly flows: McpAuthorizationFlows;
  readonly manager: McpManager;
  setOAuthRedirectUrl(url: string): void;
  createAuthProvider(server: McpServerConfig): McpOAuthProvider | undefined;
  statusesWithAuth(
    servers: readonly McpServerConfig[]
  ): Promise<McpServerStatusWithAuth[]>;
  pruneStaleCredentials(
    previous: readonly McpServerConfig[],
    next: readonly McpServerConfig[]
  ): Promise<void>;
  handleAuthorizationCallback(params: {
    code?: string;
    state?: string;
    issuer?: string;
  }): Promise<McpAuthorizationCallbackResult>;
  close(): Promise<void>;
}

/** Create an isolated MCP runtime bound to an explicit database handle. */
export function createMcpRuntime(db: Database): McpRuntime {
  const credentials = new SqliteMcpCredentialStore(db);
  const flows = new McpAuthorizationFlows();
  const oauth = createMcpAuthProviderFactory({ store: credentials, flows });
  const manager = new McpManager({
    createAuthProvider: (server) => oauth.createAuthProvider(server),
    onAuthorizationServerMismatch: (serverId) =>
      credentials.deleteAll(serverId),
  });

  return {
    credentials,
    flows,
    manager,
    setOAuthRedirectUrl: (url) => {
      oauth.setRedirectUrl(url);
    },
    createAuthProvider: (server) => oauth.createAuthProvider(server),
    statusesWithAuth: async (servers) => {
      const rows = manager.statuses(servers);
      return await Promise.all(
        rows.map(async (row) => ({
          ...row,
          authorized: await credentials.hasTokens(row.id),
        }))
      );
    },
    pruneStaleCredentials: async (previous, next) => {
      const dropped = await dropStaleMcpCredentials(
        credentials,
        previous,
        next
      );
      for (const id of dropped) {
        flows.forget(id);
      }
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
