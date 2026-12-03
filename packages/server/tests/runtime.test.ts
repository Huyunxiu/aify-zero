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

describe(startServer, () => {
  test("serves /health with caller-owned db and leaves it open after close()", async () => {
    await withTempDb("aify-start-server-", async ({ db, dataDir }) => {
      const handle = await startServer({
        host: "127.0.0.1",
        db,
        dataDir,
        migrate: false,
        webRoot: null,
        env: { AIFY_API_PORT: "0" },
      });

      try {
        expect(handle.port).toBeGreaterThan(0);
        const res = await fetch(`${handle.origin}/health`, {
          headers: { authorization: `Bearer ${handle.accessToken ?? ""}` },
        });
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
});
