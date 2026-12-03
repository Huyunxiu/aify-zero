import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { closeDb, createDb, migrateDb } from "@workspace/db";
import { describe, expect, test, vi } from "vitest";

import { SqliteMcpCredentialStore } from "../src/mcp/credentials";
import { createServerRuntime } from "../src/runtime";
import { startServer } from "../src/serve";

async function withTempDb(
  prefix: string,
  run: (ctx: {
    dir: string;
    db: ReturnType<typeof createDb>;
    dataDir: string;
  }) => Promise<void>
): Promise<void> {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  const dataDir = path.join(dir, "data");
  const db = createDb({ url: `file:${path.join(dir, "test.db")}` });
  try {
    await migrateDb(db);
    await run({ dir, db, dataDir });
  } finally {
    closeDb(db);
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withTwoRuntimes(
  run: (ctx: {
    dirA: string;
    dirB: string;
    runtimeA: ReturnType<typeof createServerRuntime>;
    runtimeB: ReturnType<typeof createServerRuntime>;
  }) => Promise<void>
): Promise<void> {
  const dirA = mkdtempSync(path.join(tmpdir(), "aify-runtime-a-"));
  const dirB = mkdtempSync(path.join(tmpdir(), "aify-runtime-b-"));
  const dbA = createDb({ url: `file:${path.join(dirA, "a.db")}` });
  const dbB = createDb({ url: `file:${path.join(dirB, "b.db")}` });

  try {
    await Promise.all([migrateDb(dbA), migrateDb(dbB)]);
    const runtimeA = createServerRuntime({
      db: dbA,
      dataDir: path.join(dirA, "data"),
    });
    const runtimeB = createServerRuntime({
      db: dbB,
      dataDir: path.join(dirB, "data"),
    });

    await Promise.all([runtimeA.start(), runtimeB.start()]);
    try {
      await run({ dirA, dirB, runtimeA, runtimeB });
    } finally {
      await Promise.all([runtimeA.stop(), runtimeB.stop()]);
    }
  } finally {
    closeDb(dbA);
    closeDb(dbB);
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  }
}

describe(createServerRuntime, () => {
  test("isolates bots and Bot Home paths across two runtime instances", async () => {
    await withTwoRuntimes(async ({ dirA, runtimeA, runtimeB }) => {
      const botA = await runtimeA.botService.createBot({ name: "Bot A" });
      await runtimeB.botService.createBot({ name: "Bot B" });

      const botsA = await runtimeA.botService.listBots();
      const botsB = await runtimeB.botService.listBots();
      expect(botsA.map((b) => b.name)).toContain("Bot A");
      expect(botsA.map((b) => b.name)).not.toContain("Bot B");
      expect(botsB.map((b) => b.name)).toContain("Bot B");
      expect(botsB.map((b) => b.name)).not.toContain("Bot A");
      expect(botA.homeDir).toContain(dirA);
    });
  });

  test("isolates outbox channels, MCP credentials, and sign-in tickets across runtimes", async () => {
    await withTwoRuntimes(async ({ runtimeA, runtimeB }) => {
      const pushedA: string[] = [];
      const unsubscribeA = runtimeA.outboxChannels.add((items) => {
        pushedA.push(...items.map((item) => item.id));
      });
      runtimeB.outboxChannels.send([
        {
          id: "b-1",
          sessionId: "s-b",
          turnId: "t-b",
          title: "B",
          body: "hello",
        },
      ]);
      expect(pushedA).toStrictEqual([]);
      unsubscribeA();

      const credentialsA = new SqliteMcpCredentialStore(runtimeA.db);
      const credentialsB = new SqliteMcpCredentialStore(runtimeB.db);
      await credentialsA.write("srv-1", "tokens", { token: "secret-a" });
      await expect(credentialsA.hasTokens("srv-1")).resolves.toBeTruthy();
      await expect(credentialsB.hasTokens("srv-1")).resolves.toBeFalsy();

      // Two runtimes own separate databases, so a token minted in one is not a
      // credential in the other.
      const mintedA = await runtimeA.auth.mintAccessToken("a");
      await expect(
        runtimeA.auth.resolve(
          new Headers({ authorization: `Bearer ${mintedA.token}` })
        )
      ).resolves.toMatchObject({ userId: "operator" });
      await expect(
        runtimeB.auth.resolve(
          new Headers({ authorization: `Bearer ${mintedA.token}` })
        )
      ).resolves.toBeUndefined();
    });
  });

  test("recovers interrupted sessions on start, releases sandboxes on stop, and leaves caller db open", async () => {
    await withTempDb("aify-runtime-lifecycle-", async ({ db, dataDir }) => {
      const runtime = createServerRuntime({ db, dataDir });

      await runtime.store.saveSession({
        id: "interrupted-s1",
        title: "Interrupted",
        metadata: {},
        status: "running",
        activeStreamId: "stale-stream",
      });

      const sandbox = await runtime.sandboxes.acquire({
        sessionId: "cached-s1",
        projectDirs: [dataDir],
        sessionDir: path.join(dataDir, "sessions", "cached-s1"),
      });
      expect(sandbox.describe().cwd).toBe(dataDir);

      const report = await runtime.start();
      expect(report.recovered.map((item) => item.sessionId)).toContain(
        "interrupted-s1"
      );

      const defaultBot = await runtime.botRepo.findById(DEFAULT_BOT_ID);
      expect(defaultBot?.id).toBe(DEFAULT_BOT_ID);

      // stop() is idempotent and leaves the caller-owned db handle open.
      await runtime.stop();
      await runtime.stop();

      // Re-acquiring yields a fresh instance, proving stop() released cached sandboxes.
      const reacquired = await runtime.sandboxes.acquire({
        sessionId: "cached-s1",
        projectDirs: [dataDir],
        sessionDir: path.join(dataDir, "sessions", "cached-s1"),
      });
      expect(reacquired).not.toBe(sandbox);
      await runtime.sandboxes.clear();

      const recoveredRow = await runtime.store.getSessionById("interrupted-s1");
      expect(recoveredRow?.activeStreamId).toBeNull();
    });
  });

  test("stop() closes MCP even when the Session Host shutdown fails", async () => {
    await withTempDb("aify-runtime-teardown-", async ({ db, dataDir }) => {
      const runtime = createServerRuntime({ db, dataDir });
      const drainFailed = new Error("drain failed");
      const hostShutdown = vi
        .spyOn(runtime.sessionHost, "shutdown")
        .mockRejectedValueOnce(drainFailed);
      const mcpClose = vi.spyOn(runtime.mcpHost, "close");

      try {
        // The drain error surfaces, but the MCP servers must still close.
        await expect(runtime.stop()).rejects.toBe(drainFailed);
        expect(mcpClose).toHaveBeenCalledOnce();
      } finally {
        hostShutdown.mockRestore();
        mcpClose.mockRestore();
      }
    });
  });

  test("stop() waits for concurrent start() so subsystems do not start after stop", async () => {
    await withTempDb("aify-runtime-race-", async ({ db, dataDir }) => {
      const runtime = createServerRuntime({ db, dataDir });
      const starting = runtime.start();
      await runtime.stop();
      await expect(starting).resolves.toBeDefined();
    });
  });
});

/**
 * One call on a protected route.
 *
 * `/health` answers anyone, so a credential is proven on a route that refuses
 * without one.
 */
const probe = (origin: string, authorization?: string): Promise<Response> =>
  fetch(`${origin}/api/rpc/lang`, {
    body: "{}",
    headers: {
      "content-type": "application/json",
      ...(authorization === undefined ? {} : { authorization }),
    },
    method: "POST",
  });

/** Start on a temp database with the port left to the operating system. */
const startOn = (
  db: ReturnType<typeof createDb>,
  dataDir: string,
  env: Record<string, string> = {}
) =>
  startServer({
    host: "127.0.0.1",
    db,
    dataDir,
    migrate: false,
    webRoot: null,
    env: { AIFY_API_PORT: "0", ...env },
  });

describe(startServer, () => {
  test("serves /health with caller-owned db and leaves it open after close()", async () => {
    await withTempDb("aify-start-server-", async ({ db, dataDir }) => {
      const handle = await startOn(db, dataDir);

      try {
        expect(handle.port).toBeGreaterThan(0);
        const res = await fetch(`${handle.origin}/health`);
        expect(res.status).toBe(200);
        await expect(res.json()).resolves.toMatchObject({ ok: true });
      } finally {
        await handle.close();
        await handle.close();
      }

      // Caller-owned db remains usable after handle.close().
      const rows = await db.$client.execute("select 1 as ok");
      expect(rows.rows).toHaveLength(1);
    });
  });

  test("mints a token on a fresh database and opens a protected route with it", async () => {
    await withTempDb("aify-start-server-token-", async ({ db, dataDir }) => {
      const handle = await startOn(db, dataDir);

      try {
        // A fresh install has no credential, so this is the only way in.
        expect(handle.accessToken).toBeTypeOf("string");

        const token = handle.accessToken;

        if (token === undefined) {
          throw new Error("the first start minted no Access Token");
        }

        const authenticated = await probe(handle.origin, `Bearer ${token}`);
        expect(authenticated.status).toBe(200);

        const anonymous = await probe(handle.origin);
        expect(anonymous.status).toBe(401);
      } finally {
        await handle.close();
      }
    });
  });

  test("mints nothing on a later start and keeps the first token working", async () => {
    await withTempDb("aify-start-server-reuse-", async ({ db, dataDir }) => {
      const first = await startOn(db, dataDir);
      const token = first.accessToken;

      await first.close();

      if (token === undefined) {
        throw new Error("the first start minted no Access Token");
      }

      const second = await startOn(db, dataDir);

      try {
        // The device already has its token, so this run prints none.
        expect(second.accessToken).toBeUndefined();

        // The row and the signing secret outlive the process.
        const res = await probe(second.origin, `Bearer ${token}`);
        expect(res.status).toBe(200);
      } finally {
        await second.close();
      }
    });
  });

  test("mints another token when the environment asks for one", async () => {
    await withTempDb("aify-start-server-new-", async ({ db, dataDir }) => {
      const first = await startOn(db, dataDir);
      const token = first.accessToken;

      await first.close();

      if (token === undefined) {
        throw new Error("the first start minted no Access Token");
      }

      const second = await startOn(db, dataDir, { AIFY_NEW_ACCESS_TOKEN: "1" });

      try {
        const replacement = second.accessToken;

        expect(replacement).toBeTypeOf("string");

        if (replacement === undefined) {
          throw new Error("AIFY_NEW_ACCESS_TOKEN minted no Access Token");
        }

        // A replacement adds a device; it does not revoke the older one.
        await expect(
          probe(second.origin, `Bearer ${replacement}`)
        ).resolves.toHaveProperty("status", 200);
        await expect(
          probe(second.origin, `Bearer ${token}`)
        ).resolves.toHaveProperty("status", 200);
      } finally {
        await second.close();
      }
    });
  });
});
