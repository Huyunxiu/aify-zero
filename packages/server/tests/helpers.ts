import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { McpConnectionHandle, RuntimeMcpServer } from "@workspace/agent";
import { closeDb, createDb, migrateDb } from "@workspace/db";
import type { Database } from "@workspace/db";
import type { EnvTable } from "@workspace/shared/web-origin";
import type { Hono } from "hono";

import { createApp } from "../src/app";
import type { HonoEnv } from "../src/hono-env";
import type { BrainAccessServiceDeps } from "../src/network/brain-access.service";
import type { BuiltInPluginRegistry } from "../src/plugin/builtin-plugins";
import type { PluginCanvasAiCompleteFn } from "../src/plugin/canvas/ai-complete.service";
import type {
  GitRunnerPort,
  RegistryFetchFn,
  RuntimeProbePort,
  SkillsClientPort,
} from "../src/plugin/registry/types";
import type { LocalComputerProbeFn } from "../src/routers/computer/computer.probe";
import type { RemoteComputerClient } from "../src/routers/computer/computer.service";
import type { AppRouterClient } from "../src/routers/index";
import { createServerRuntime } from "../src/runtime";
import type { ServerRuntime } from "../src/runtime";
import type { SandboxRegistryOptions } from "../src/sandbox/registry";
import { SQLiteStore } from "../src/storage/sqlite-store";
import type { SQLiteStoreOptions } from "../src/storage/sqlite-store";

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
  /** The id of the row behind {@link token}; the device list marks it "this one". */
  readonly tokenId: string;
  /** The header that presents {@link token}. */
  readonly authHeaders: { readonly authorization: string };
  close(): Promise<void>;
}

export interface CreateTestServerOptions {
  /**
   * The directory that holds `test.db`.
   *
   * A test that starts a second server on the same data passes the first
   * server's directory here; a caller that passes it also removes it.
   */
  readonly dir?: string;
  readonly dataDir?: string;
  readonly env?: EnvTable;
  /** Override the host home directory containing global skill roots. */
  readonly skillHomeDir?: string;
  /** Host application version for Plugin `minHostVersion` checks. */
  readonly hostVersion?: string;
  /** Opens one MCP connection; tests pass a fake transport. */
  readonly createMcpConnection?: (
    server: RuntimeMcpServer
  ) => McpConnectionHandle;
  /** Optional Registry adapter ports for offline deterministic integration tests. */
  readonly registryFetch?: RegistryFetchFn;
  readonly registryGit?: GitRunnerPort;
  readonly registryRuntimeProbe?: RuntimeProbePort;
  readonly registrySkillsClient?: SkillsClientPort;
  readonly registrySecretLookup?: (key: string) => string | undefined;
  readonly builtInPlugins?: (registry: BuiltInPluginRegistry) => void;
  readonly completeCanvasAi?: PluginCanvasAiCompleteFn;
  readonly probeLocalComputer?: LocalComputerProbeFn;
  readonly sandboxAdapterFactories?: SandboxRegistryOptions["adapterFactories"];
  readonly workerDisconnectGraceMs?: number;
  readonly workerBundlePath?: string;
  readonly resolveRemoteComputer?: (
    computerId: string
  ) => RemoteComputerClient | undefined;
  readonly brainAccessOverrides?: Pick<
    BrainAccessServiceDeps,
    | "discoverInterfaces"
    | "detectTailscaleServe"
    | "probePort"
    | "isRelayConnected"
  >;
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
  const dir = options.dir ?? mkdtempSync(path.join(tmpdir(), prefix));
  const dataDir = options.dataDir ?? path.join(dir, "data");
  const db = createDb({ url: `file:${path.join(dir, "test.db")}` });
  await migrateDb(db);

  const runtime = createServerRuntime({
    db,
    dataDir,
    ...(options.env === undefined ? {} : { env: { ...options.env } }),
    ...(options.skillHomeDir === undefined
      ? {}
      : { skillHomeDir: options.skillHomeDir }),
    ...(options.hostVersion === undefined
      ? {}
      : { hostVersion: options.hostVersion }),
    ...(options.createMcpConnection === undefined
      ? {}
      : { createMcpConnection: options.createMcpConnection }),
    ...(options.registryFetch === undefined
      ? {}
      : { registryFetch: options.registryFetch }),
    ...(options.registryGit === undefined
      ? {}
      : { registryGit: options.registryGit }),
    ...(options.registryRuntimeProbe === undefined
      ? {}
      : { registryRuntimeProbe: options.registryRuntimeProbe }),
    ...(options.registrySkillsClient === undefined
      ? {}
      : { registrySkillsClient: options.registrySkillsClient }),
    ...(options.registrySecretLookup === undefined
      ? {}
      : { registrySecretLookup: options.registrySecretLookup }),
    ...(options.builtInPlugins === undefined
      ? {}
      : { builtInPlugins: options.builtInPlugins }),
    ...(options.completeCanvasAi === undefined
      ? {}
      : { completeCanvasAi: options.completeCanvasAi }),
    ...(options.probeLocalComputer === undefined
      ? {}
      : { probeLocalComputer: options.probeLocalComputer }),
    ...(options.sandboxAdapterFactories === undefined
      ? {}
      : { sandboxAdapterFactories: options.sandboxAdapterFactories }),
    ...(options.workerDisconnectGraceMs === undefined
      ? {}
      : { workerDisconnectGraceMs: options.workerDisconnectGraceMs }),
    ...(options.workerBundlePath === undefined
      ? {}
      : { workerBundlePath: options.workerBundlePath }),
    ...(options.resolveRemoteComputer === undefined
      ? {}
      : { resolveRemoteComputer: options.resolveRemoteComputer }),
    ...(options.brainAccessOverrides === undefined
      ? {}
      : { brainAccessOverrides: options.brainAccessOverrides }),
  });
  const { id: tokenId, token } =
    await runtime.auth.mintAccessToken("test-server");
  const authHeaders = { authorization: `Bearer ${token}` };
  const app = createApp({
    runtime,
    env: options.env ?? {},
    webRoot: null,
    ...(options.workerBundlePath === undefined
      ? {}
      : { workerBundlePath: options.workerBundlePath }),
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
      if (options.dir === undefined) {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    dataDir,
    db,
    dir,
    runtime,
    token,
    tokenId,
  };
}

/** A migrated database and the store a storage-unit test drives. */
export interface TestStore {
  readonly dir: string;
  readonly db: Database;
  readonly store: SQLiteStore;
  close(): void;
}

/**
 * Open one isolated temp database and a SQLiteStore over it.
 *
 * A storage-unit test starts here instead of assembling its own migrated
 * database, and closes the database and the directory with `close()`.
 */
export async function openTestStore(
  prefix: string,
  options: SQLiteStoreOptions = {}
): Promise<TestStore> {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  const db = createDb({ url: `file:${path.join(dir, "test.db")}` });
  await migrateDb(db);
  return {
    dir,
    db,
    store: new SQLiteStore(db, options),
    close: () => {
      closeDb(db);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
