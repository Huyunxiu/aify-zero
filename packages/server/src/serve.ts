/**
 * HTTP entrypoint: bind the Hono app and WebSocket channels to a listening port.
 */
import type { Server } from "node:http";

import { serve } from "@hono/node-server";
import type { ServerType } from "@hono/node-server";
import { closeDb, createDb, migrateDb } from "@workspace/db";
import type { Database } from "@workspace/db";
import {
  formatOrigin,
  resolveApiEndpoint,
} from "@workspace/shared/api-endpoint";
import { resolveApiToken } from "@workspace/shared/api-token";
import {
  PUBLIC_ORIGIN_ENV,
  resolvePublicOrigin,
  resolveTrustedOrigins,
} from "@workspace/shared/auth-session";
import {
  DEFAULT_API_HOST,
  DEFAULT_API_PORT,
} from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { postServerReadyMessage } from "@workspace/shared/server-ready";

import { createApp } from "./app";
import { resolveDataDir } from "./config";
import { issueLoginLink, resolveLoginWebOrigin } from "./login-link";
import { createServerRuntime } from "./runtime";
import type { ServerRuntime } from "./runtime";
import { attachWebSocket } from "./ws";

/** Listen address: explicit options first, then environment, then loopback + 18086. */
export interface ListenAddress {
  readonly host: string;
  readonly port: number;
}

/** Startup options for `startServer`. */
export interface ServerOptions {
  /** Listen hostname; defaults to `AIFY_API_HOST`, then `127.0.0.1`. */
  readonly host?: string;
  /** Listen port; defaults to `AIFY_API_PORT`, then 18086. Pass 0 for an ephemeral port. */
  readonly port?: number;
  /** Run migrations before serving (default true); disable only when embedding into an already-migrated DB. */
  readonly migrate?: boolean;
  /** Optional caller-owned database handle; when omitted `startServer` opens and closes its own handle. */
  readonly db?: Database;
  /** Optional data directory root; defaults to `AIFY_DATA_DIR` or `~/.aify-zero`. */
  readonly dataDir?: string;
  /** Optional migrations directory override. */
  readonly migrationsFolder?: string;
  /** Optional Access Token resolver; defaults to `resolveApiToken`. */
  readonly apiToken?: () => string;
  /** Optional Trusted Origin Set override. */
  readonly trustedOrigins?: ReadonlySet<string>;
  /** Optional web bundle directory; `null` disables static hosting. */
  readonly webRoot?: string | null;
  /** Optional environment table override. */
  readonly env?: NodeJS.ProcessEnv;
}

/** Handle to a running server instance. */
export interface ServerHandle {
  /** Reachable origin such as `http://127.0.0.1:18086`. */
  readonly origin: string;
  readonly host: string;
  /** Actual bound TCP port. */
  readonly port: number;
  /** Stop listeners, runtime subsystems, and owned database handle. Idempotent. */
  close(): Promise<void>;
  /** Issue a Sign-in Link bound to this runtime instance. */
  loginUrl(): Promise<string>;
}

const isWildcardHost = (host: string): boolean =>
  host === "0.0.0.0" || host === "::" || host === "[::]";

const isLoopbackHost = (host: string): boolean =>
  host === "127.0.0.1" || host === "::1" || host === "localhost";

/** Resolve listen address from environment variables, failing early on invalid ports. */
export function resolveListenAddress(): ListenAddress {
  const { host, port } = resolveApiEndpoint();

  return { host, port };
}

/**
 * Start the HTTP/WebSocket API server and its runtime subsystems.
 *
 * @param options - Listen address, database, data directory, and auth overrides.
 * @returns Handle with bound origin, login link generator, and idempotent `close()`.
 */
export async function startServer(
  options: ServerOptions = {}
): Promise<ServerHandle> {
  const env = options.env ?? process.env;
  // Only consult the environment for the parts the caller did not supply, so an
  // explicit host/port pair is not rejected by an unrelated malformed env var.
  const resolved =
    options.host === undefined || options.port === undefined
      ? resolveApiEndpoint({ env })
      : undefined;
  const host = options.host ?? resolved?.host ?? DEFAULT_API_HOST;
  const port = options.port ?? resolved?.port ?? DEFAULT_API_PORT;

  // Validate or initialize the Access Token before touching the database or binding a port.
  if (options.apiToken === undefined) {
    resolveApiToken();
  }

  const dataDir = options.dataDir ?? resolveDataDir(env);
  const ownsDb = options.db === undefined;
  const db =
    options.db ??
    createDb({
      ...(options.dataDir === undefined ? {} : { dataDir: options.dataDir }),
      env,
    });

  let runtime: ServerRuntime | undefined;
  let startedRuntime = false;

  try {
    // Table schema is a startup precondition; abort before serving on Schema Drift.
    if (options.migrate !== false) {
      await migrateDb(db, {
        ...(options.migrationsFolder === undefined
          ? {}
          : { migrationsFolder: options.migrationsFolder }),
        env,
      });
    }

    runtime = createServerRuntime({ db, dataDir, env });
    await runtime.start();
    startedRuntime = true;

    const trustedOrigins = options.trustedOrigins ?? resolveTrustedOrigins(env);
    const app = createApp({
      runtime,
      ...(options.apiToken === undefined ? {} : { apiToken: options.apiToken }),
      trustedOrigins,
      ...(options.webRoot === undefined ? {} : { webRoot: options.webRoot }),
      env,
    });

    const server = await new Promise<ServerType>((resolve, reject) => {
      const onError = (error: Error): void => reject(error);
      const created = serve({ fetch: app.fetch, hostname: host, port }, () => {
        // The listener has done its job; keep a runtime listener below so a
        // later error is logged instead of being swallowed by a settled promise.
        created.off("error", onError);
        resolve(created);
      });

      created.once("error", onError);
    });

    server.on("error", (error) => {
      console.error("[api] server error", error);
    });

    const closeWebSocket = attachWebSocket(server as unknown as Server, {
      runtime,
      ...(options.apiToken === undefined ? {} : { apiToken: options.apiToken }),
      trustedOrigins,
      env,
    });

    const address = server.address();

    if (address === null || typeof address === "string") {
      await closeWebSocket();
      throw new Error("API server did not report a TCP address");
    }

    // Bind the MCP OAuth loopback URL only after the actual TCP port is known.
    runtime.mcp.setOAuthRedirectUrl(
      `http://127.0.0.1:${address.port}/api/mcp/oauth/callback`
    );

    const activeRuntime = runtime;
    let closing: Promise<void> | undefined;

    const close = async (): Promise<void> => {
      const http = server as unknown as Server;

      await activeRuntime.stop();
      // Close WebSockets cleanly before force-closing remaining HTTP keep-alive sockets.
      await closeWebSocket();
      http.closeIdleConnections();
      http.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        http.close((error) => {
          if (error) {
            reject(error);
            return;
          }

          resolve();
        });
      });
      if (ownsDb) {
        closeDb(db);
      }
    };

    const publicOrigin = resolvePublicOrigin(env);
    const printableOrigin =
      publicOrigin ??
      formatOrigin(
        isWildcardHost(host) ? DEFAULT_API_HOST : host,
        address.port
      );

    if (publicOrigin === undefined && !isLoopbackHost(host)) {
      logger.warn(
        `[auth] set ${PUBLIC_ORIGIN_ENV} so login links work outside this machine`
      );
    }

    return {
      close: () => {
        closing ??= close();

        return closing;
      },
      host,
      loginUrl: async () => {
        const userId = await activeRuntime.authStore.ensureOperator();
        const link = await issueLoginLink({
          authStore: activeRuntime.authStore,
          userId,
          webOrigin: await resolveLoginWebOrigin(printableOrigin, env),
        });

        return link.url;
      },
      origin: formatOrigin(host, address.port),
      port: address.port,
    };
  } catch (error) {
    if (startedRuntime && runtime !== undefined) {
      await runtime.stop().catch((stopError: unknown) => {
        logger.warn("[startup] failed to stop runtime after error", stopError);
      });
    }
    if (ownsDb) {
      closeDb(db);
    }
    throw error;
  }
}

/**
 * Run as a resident process: start the server, emit the Ready Message, and shut down on signals.
 */
export async function runServerProcess(): Promise<void> {
  const handle = await startServer();

  // Emit Ready Message before logging so Electron can forward requests immediately.
  postServerReadyMessage(handle.origin);
  process.stdout.write(`[api] listening on ${handle.origin}\n`);

  // Print the Sign-in Link on its own line; failure here must not block startup.
  try {
    const loginUrl = await handle.loginUrl();

    process.stdout.write(`[auth] sign in: ${loginUrl}\n`);
  } catch (error) {
    logger.warn("[auth] failed to create a login link", error);
  }

  let closing: Promise<void> | undefined;
  const shutdown = (): void => {
    closing ??= handle.close().then(
      () => {
        process.exit(0);
      },
      (error: unknown) => {
        console.error(error);
        process.exit(1);
      }
    );
  };

  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}
