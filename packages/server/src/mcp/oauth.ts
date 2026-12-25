import type { McpAuthorizationFlows, RuntimeMcpServer } from "@workspace/agent";
import {
  mcpCredentialResourceKey,
  mcpCredentialScope,
  McpOAuthProvider,
} from "@workspace/agent";
import { logger } from "@workspace/shared/logger";

import type { SqliteMcpCredentialStore } from "./credentials";

export interface McpOAuthFactory {
  setRedirectUrl(value: string): void;
  createAuthProvider(server: RuntimeMcpServer): McpOAuthProvider | undefined;
}

/**
 * Create an instance-scoped OAuth provider factory bound to one credential store and flow map.
 *
 * The callback URL may only be known after `startServer` binds an ephemeral port (`AIFY_API_PORT=0`).
 */
export function createMcpAuthProviderFactory(options: {
  readonly store: SqliteMcpCredentialStore;
  readonly flows: McpAuthorizationFlows;
}): McpOAuthFactory {
  let redirectUrl: string | undefined;

  return {
    setRedirectUrl(value: string): void {
      redirectUrl = value;
    },

    createAuthProvider(server: RuntimeMcpServer): McpOAuthProvider | undefined {
      if (server.auth?.type !== "oauth" || server.transport.type === "stdio") {
        return undefined;
      }

      if (redirectUrl === undefined) {
        logger.warn(
          "[mcp] OAuth redirect URL is not set yet; authorization is unavailable"
        );
        return undefined;
      }

      const scopeRef = mcpCredentialScope(server);
      const resourceKey = mcpCredentialResourceKey(server);
      return new McpOAuthProvider({
        serverId: server.id,
        store: options.store.scoped({
          scope: scopeRef.scope,
          scopeId: scopeRef.scopeId,
          resourceKey,
        }),
        redirectUrl,
        onState: (state) => {
          // Store a config snapshot so the callback uses the server configuration at initiation time.
          options.flows.register(state, server);
        },
      });
    },
  };
}
