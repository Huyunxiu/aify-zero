import type {
  McpAuthorizationFlows,
  McpCredentialStore,
  McpServerConfig,
} from "@workspace/agent";
import { McpOAuthProvider } from "@workspace/agent";
import { logger } from "@workspace/shared/logger";

export interface McpOAuthFactory {
  setRedirectUrl(value: string): void;
  createAuthProvider(server: McpServerConfig): McpOAuthProvider | undefined;
}

/**
 * Create an instance-scoped OAuth provider factory bound to one credential store and flow map.
 *
 * The callback URL may only be known after `startServer` binds an ephemeral port (`AIFY_API_PORT=0`).
 */
export function createMcpAuthProviderFactory(options: {
  readonly store: McpCredentialStore;
  readonly flows: McpAuthorizationFlows;
}): McpOAuthFactory {
  let redirectUrl: string | undefined;

  return {
    setRedirectUrl(value: string): void {
      redirectUrl = value;
    },

    createAuthProvider(server: McpServerConfig): McpOAuthProvider | undefined {
      if (server.auth?.type !== "oauth" || server.transport.type === "stdio") {
        return undefined;
      }

      if (redirectUrl === undefined) {
        logger.warn(
          "[mcp] OAuth redirect URL is not set yet; authorization is unavailable"
        );
        return undefined;
      }

      return new McpOAuthProvider({
        serverId: server.id,
        store: options.store,
        redirectUrl,
        onState: (state) => {
          // Store a config snapshot so the callback uses the server configuration at initiation time.
          options.flows.register(state, server);
        },
      });
    },
  };
}
