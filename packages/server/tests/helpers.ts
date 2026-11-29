import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { McpConnectionHandle, McpServerConfig } from "@workspace/agent";
import { closeDb, createDb, migrateDb } from "@workspace/db";
import type { Database } from "@workspace/db";
import type { AuthEnv } from "@workspace/shared/auth-session";
import type { Hono } from "hono";

import { createApp } from "../src/app";
import type { HonoEnv } from "../src/hono-env";
import type { AppRouterClient } from "../src/routers/index";
import { createServerRuntime } from "../src/runtime";
import type { ServerRuntime } from "../src/runtime";

export const TEST_API_TOKEN = "test-api-token";

export const authHeaders = {
  authorization: `Bearer ${TEST_API_TOKEN}`,
} as const;

const noopDb = createDb({ url: ":memory:" });

/**
 * Lightweight in-memory runtime for HTTP/WebSocket tests that never hit SQLite.
 */
export const testRuntime: ServerRuntime = createServerRuntime({
  db: noopDb,
  dataDir: path.join(tmpdir(), "aify-test-noop"),
});

/**
 * Lightweight test app with fixed Access Token and disabled static web hosting.
 */
export const testApp = createApp({
  runtime: testRuntime,
  apiToken: () => TEST_API_TOKEN,
  env: {},
  webRoot: null,
});

export interface TestServer {
  readonly dir: string;
  readonly dataDir: string;
  readonly db: Database;
  readonly runtime: ServerRuntime;
  readonly app: Hono<HonoEnv>;
  readonly client: AppRouterClient;
  close(): Promise<void>;
}

export interface CreateTestServerOptions {
  readonly dataDir?: string;
  readonly env?: AuthEnv;
  readonly trustedOrigins?: ReadonlySet<string>;
  /** Internal seam for tests: replace how the MCP host opens one connection. */
  readonly createMcpConnection?: (
    server: McpServerConfig
  ) => McpConnectionHandle;
}

/**
 * Create an isolated, migrated database, ServerRuntime, Hono app, and oRPC client
 * rooted in a fresh temporary directory.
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
    ...(options.createMcpConnection === undefined
      ? {}
      : { createMcpConnection: options.createMcpConnection }),
  });
  const app = createApp({
    runtime,
    apiToken: () => TEST_API_TOKEN,
    trustedOrigins: options.trustedOrigins,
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
    dir,
    dataDir,
    db,
    runtime,
    app,
    client,
    close: async () => {
      await runtime.stop();
      closeDb(db);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
