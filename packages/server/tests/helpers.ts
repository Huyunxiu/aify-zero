import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { McpConnectionHandle, McpServerConfig } from "@workspace/agent";
import { closeDb, createDb, migrateDb } from "@workspace/db";
import type { Database } from "@workspace/db";
import type { EnvTable } from "@workspace/shared/web-origin";
import type { Hono } from "hono";

import { createApp } from "../src/app";
import type { HonoEnv } from "../src/hono-env";
import type { AppRouterClient } from "../src/routers/index";
import { createServerRuntime } from "../src/runtime";
import type { ServerRuntime } from "../src/runtime";

/** A migrated database, a runtime, and one Access Token to drive both. */
export interface TestServer {
  readonly dir: string;
  readonly dataDir: string;
  readonly db: Database;
  readonly runtime: ServerRuntime;
  readonly app: Hono<HonoEnv>;
  readonly client: AppRouterClient;
  /** The clear token minted for this server. */
  readonly token: string;
  /** The header that presents {@link token}. */
  readonly authHeaders: { readonly authorization: string };
  close(): Promise<void>;
}

export interface CreateTestServerOptions {
  readonly dataDir?: string;
  readonly env?: EnvTable;
  /** Opens one MCP connection; tests pass a fake transport. */
  readonly createMcpConnection?: (
    server: McpServerConfig
  ) => McpConnectionHandle;
}

/**
 * Create an isolated, migrated database, ServerRuntime, Hono app, and oRPC client
 * rooted in a fresh temporary directory.
 *
 * It mints one Access Token, so the tests exercise the same credential path a real
 * device does. Nothing is stubbed on the authentication side.
 */
export async function createTestServer(
  prefix: string,
  options: CreateTestServerOptions = {}
): Promise<TestServer> {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  const dataDir = options.dataDir ?? path.join(dir, "data");
  const db = createDb({ url: `file:${path.join(dir, "test.db")}` });
  await migrateDb(db);

  const runtime = createServerRuntime({
    db,
    dataDir,
    ...(options.env === undefined ? {} : { env: { ...options.env } }),
    ...(options.createMcpConnection === undefined
      ? {}
      : { createMcpConnection: options.createMcpConnection }),
  });
  const { token } = await runtime.auth.mintAccessToken("test-server");
  const authHeaders = { authorization: `Bearer ${token}` };
  const app = createApp({
    runtime,
    env: options.env ?? {},
    webRoot: null,
  });
  const client: AppRouterClient = createORPCClient(
    new RPCLink({
      url: "http://aify.test/api/rpc",
      headers: authHeaders,
      fetch: async (request) => await app.request(request),
    })
  );

  return {
    app,
    authHeaders,
    client,
    close: async () => {
      await runtime.stop();
      closeDb(db);
      rmSync(dir, { recursive: true, force: true });
    },
    dataDir,
    db,
    dir,
    runtime,
    token,
  };
}

/** One shared server for the tests that only need a working credential. */
const shared = await createTestServer("aify-shared-");

export const testRuntime: ServerRuntime = shared.runtime;
export const testApp: Hono<HonoEnv> = shared.app;
export const TEST_API_TOKEN: string = shared.token;
export const { authHeaders } = shared;
