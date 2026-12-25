/**
 * HTTP entrypoint: bind the Hono app and WebSocket channels to a listening port.
 */
import type { Server } from "node:http";
import os from "node:os";

import { serve } from "@hono/node-server";
import type { ServerType } from "@hono/node-server";
import { closeDb, createDb, migrateDb } from "@workspace/db";
import type { Database } from "@workspace/db";
import {
  formatOrigin,
  resolveApiEndpoint,
} from "@workspace/shared/api-endpoint";
import {
  DEFAULT_API_HOST,
  DEFAULT_API_PORT,
  MINT_ACCESS_TOKEN_ENV,
  SHELL_ACCESS_TOKEN_ENV,
} from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import {
  hasParentPort,
  postServerReadyMessage,
} from "@workspace/shared/server-ready";
import {
  buildSignInUrl,
  PUBLIC_ORIGIN_ENV,
  resolvePublicOrigin,
} from "@workspace/shared/web-origin";
import type { EnvTable } from "@workspace/shared/web-origin";

import { createApp } from "./app";
import { resolveDataDir } from "./config";
import { resolveWebAppOrigin } from "./login-link";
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
  /** Mint a fresh Access Token even when this instance already has one. */
  readonly newAccessToken?: boolean;
  /** Optional web bundle directory; `null` disables static hosting. */
  readonly webRoot?: string | null;
  /** Optional environment table override. */
  readonly env?: NodeJS.ProcessEnv;
  /** Host application version for Plugin `minHostVersion` checks. */
  readonly hostVersion?: string;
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
  /**
   * The Access Token this run minted for its parent process, when it minted one.
   *
   * A standalone server keeps no token of its own and answers `undefined`: it
   * prints a Sign-in Ticket instead, and the device exchanges it.
   */
  readonly accessToken: string | undefined;
  /** The address that carries this run's Sign-in Ticket, when it minted one. */
  signInUrl(): Promise<string | undefined>;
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
 * Mint the Access Token the owning process needs, when it needs one.
 *
 * Naming the token after the host makes the device list readable: the first row
 * says which machine it belongs to instead of "device 1".
 *
 * A parent that carries a token gets a replacement only while this server refuses
 * that token. A file can outlive the database it was minted from, and a device can
 * be revoked, and either leaves the parent holding a credential that answers 401.
 * Asking the identity service is the only way to know: the parent cannot read the
 * hash rule, and it must not decide alone.
 *
 * @param runtime - The runtime that owns the identity service.
 * @param env - The environment table.
 * @returns The clear token, or `undefined` when this run mints none.
 */
const mintStartupAccessToken = async (
  runtime: ServerRuntime,
  env: EnvTable
): Promise<string | undefined> => {
  const carried = env[SHELL_ACCESS_TOKEN_ENV]?.trim();

  if (carried !== undefined && carried !== "") {
    const identity = await runtime.auth.resolve(
      new Headers({ authorization: `Bearer ${carried}` })
    );

    if (identity !== undefined) {
      return undefined;
    }

    const replacement = await runtime.auth.mintAccessToken(os.hostname());

    return replacement.token;
  }

  const hasAny = await runtime.auth.hasAccessTokens();
  const asked = env[MINT_ACCESS_TOKEN_ENV]?.trim() === "1";

  if (hasAny && !asked) {
    return undefined;
  }

  const minted = await runtime.auth.mintAccessToken(os.hostname());

  return minted.token;
};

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

    runtime = createServerRuntime({
      db,
      dataDir,
      env,
      ...(options.hostVersion === undefined
        ? {}
        : { hostVersion: options.hostVersion }),
    });
    await runtime.start();
    startedRuntime = true;

    const app = createApp({
      runtime,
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
    });

    const address = server.address();

    if (address === null || typeof address === "string") {
      await closeWebSocket();
      throw new Error("API server did not report a TCP address");
    }

    // Bind the MCP OAuth loopback URL only after the actual TCP port is known.
    runtime.mcpHost.setRedirectUrl(
      `http://127.0.0.1:${address.port}/api/mcp/oauth/callback`
    );

    // Two shapes, decided by who started this process. A parent process is the
    // desktop shell: it takes an Access Token over the Ready Message and needs no
    // link. A standalone server serves a human, so it mints a Sign-in Ticket that
    // expires in ten minutes and buys one exchange.
    const embedded = hasParentPort();
    const accessToken = embedded
      ? await mintStartupAccessToken(runtime, env)
      : undefined;
    const mintedTicket = embedded
      ? undefined
      : await runtime.auth.mintSignInTicket(os.hostname());
    const signInTicket = mintedTicket?.token;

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
        `[auth] set ${PUBLIC_ORIGIN_ENV} so the sign-in link works outside this machine`
      );
    }

    return {
      close: () => {
        closing ??= close();

        return closing;
      },
      host,
      accessToken,
      signInUrl: async () =>
        signInTicket === undefined
          ? undefined
          : buildSignInUrl({
              ticket: signInTicket,
              webOrigin: await resolveWebAppOrigin(printableOrigin, env),
            }),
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
export async function runServerProcess(
  options: ServerOptions = {}
): Promise<void> {
  const handle = await startServer(options);

  // Emit Ready Message before logging so Electron can forward requests immediately.
  postServerReadyMessage(handle.origin, handle.accessToken);
  process.stdout.write(`[api] listening on ${handle.origin}\n`);

  // A parent process takes the credential over IPC, so printing it would put a
  // live credential in a log for no reason. Only a human-facing server prints.
  if (!hasParentPort()) {
    try {
      const signInUrl = await handle.signInUrl();

      process.stdout.write(
        signInUrl === undefined
          ? "[auth] this run minted no sign-in ticket\n"
          : `[auth] sign in: ${signInUrl}\n`
      );
    } catch (error) {
      logger.warn("[auth] failed to build the sign-in link", error);
    }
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
