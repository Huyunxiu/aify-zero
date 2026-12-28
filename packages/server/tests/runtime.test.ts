import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { closeDb, createDb, migrateDb } from "@workspace/db";
import { describe, expect, test, vi } from "vitest";

import { SqliteMcpCredentialStore } from "../src/mcp/credentials";
import { createServerRuntime } from "../src/runtime";
import { startServer } from "../src/serve";

/** Read one frame, or give up after `ms` so a missing event fails the test. */
const readWithDeadline = async <T>(
  reader: ReadableStreamDefaultReader<T>,
  ms: number
): Promise<T | null> => {
  let handle: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      reader.read().then(({ value }) => value ?? null),
      new Promise<null>((resolve) => {
        handle = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } finally {
    if (handle !== undefined) {
      clearTimeout(handle);
    }
  }
};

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
  test("rejects a malformed AIFY_HOST_VERSION", async () => {
    await withTempDb("aify-runtime-host-version-", ({ db, dataDir }) => {
      expect(() =>
        createServerRuntime({
          db,
          dataDir,
          env: { AIFY_HOST_VERSION: "not-semver" },
        })
      ).toThrow("Invalid host version");
      return Promise.resolve();
    });
  });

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
          kind: "done",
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

  test("forwards a fired timer's removal to the session activity stream", async () => {
    await withTempDb("aify-runtime-timer-", async ({ db, dataDir }) => {
      const runtime = createServerRuntime({
        db,
        dataDir,
        env: { AIFY_TIMER_SCAN_MS: "5" },
      });
      await runtime.start();
      const reader = runtime.agentRunner.subscribe("s-timer").getReader();

      try {
        const timer = await runtime.store.insertTimer({
          sessionId: "s-timer",
          toolCallId: "tc-timer-fire",
          note: "fire me",
          dueAt: Date.now() - 1,
          payload: { model: { providerId: "p", modelId: "m" } },
        });

        const ready = await reader.read();
        expect(ready.value?.type).toBe("ready");
        // A missing broadcast leaves this read open forever, so it has a deadline.
        await expect(readWithDeadline(reader, 2000)).resolves.toMatchObject({
          type: "activity",
          activity: { kind: "timer", action: "removed", id: timer.id },
        });
      } finally {
        await reader.cancel();
        await runtime.stop();
      }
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

/**
 * Run one start with a parent process present, the way Electron spawns it.
 *
 * `postServerReadyMessage` writes to `process.parentPort`; a stub is enough.
 */
const withParentPort = async <T>(run: () => Promise<T>): Promise<T> => {
  Object.defineProperty(process, "parentPort", {
    configurable: true,
    value: { postMessage: () => {} },
  });

  try {
    return await run();
  } finally {
    Reflect.deleteProperty(process, "parentPort");
  }
};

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
  test("forwards hostVersion to Plugin manifest checks", async () => {
    await withTempDb(
      "aify-start-server-host-version-",
      async ({ db, dataDir, dir }) => {
        const handle = await startServer({
          host: "127.0.0.1",
          db,
          dataDir,
          migrate: false,
          webRoot: null,
          hostVersion: "2.0.0",
          env: { AIFY_API_PORT: "0" },
        });
        try {
          const ticket = new URL(
            String(await handle.signInUrl())
          ).searchParams.get("ticket");
          const exchanged = await fetch(`${handle.origin}/api/auth/redeem`, {
            body: "{}",
            headers: {
              authorization: `Bearer ${String(ticket)}`,
              "content-type": "application/json",
            },
            method: "POST",
          });
          const { token } = (await exchanged.json()) as { token: string };
          const writePlugin = (name: string, minHostVersion: string) => {
            const pluginDir = path.join(dir, name);
            mkdirSync(path.join(pluginDir, "skills", `${name}-skill`), {
              recursive: true,
            });
            writeFileSync(
              path.join(pluginDir, "aify-plugin.json"),
              JSON.stringify({
                manifestVersion: 1,
                name,
                version: "1.0.0",
                minHostVersion,
              })
            );
            writeFileSync(
              path.join(pluginDir, "skills", `${name}-skill`, "SKILL.md"),
              `---\nname: ${name}-skill\ndescription: ${name}\n---\nBody`
            );
            return pluginDir;
          };
          const linkPlugin = async (pluginDir: string) => {
            const response = await fetch(
              `${handle.origin}/api/rpc/plugin/linkLocal`,
              {
                method: "POST",
                headers: {
                  authorization: `Bearer ${token}`,
                  "content-type": "application/json",
                },
                body: JSON.stringify({ json: { path: pluginDir } }),
              }
            );
            return { status: response.status, body: await response.text() };
          };
          const ok = await linkPlugin(writePlugin("host-ok", "2.0.0"));
          const tooNew = await linkPlugin(writePlugin("host-new", "2.0.1"));
          expect({
            okStatus: ok.status,
            tooNewStatus: tooNew.status,
            tooNewCode: tooNew.body.includes("PLUGIN_UNSUPPORTED_VERSION"),
          }).toStrictEqual({
            okStatus: 200,
            tooNewStatus: 400,
            tooNewCode: true,
          });
        } finally {
          await handle.close();
        }
      }
    );
  });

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

  test("mints a Sign-in Ticket on a fresh database, and the exchange opens a route", async () => {
    await withTempDb("aify-start-server-ticket-", async ({ db, dataDir }) => {
      const handle = await startOn(db, dataDir);

      try {
        // A standalone server serves a human, so it prints a ticket and keeps no
        // Access Token of its own.
        expect(handle.accessToken).toBeUndefined();

        const link = await handle.signInUrl();

        expect(link).toContain("ticket=");

        const ticket = new URL(String(link)).searchParams.get("ticket");

        const exchanged = await fetch(`${handle.origin}/api/auth/redeem`, {
          body: "{}",
          headers: {
            authorization: `Bearer ${String(ticket)}`,
            "content-type": "application/json",
          },
          method: "POST",
        });

        expect(exchanged.status).toBe(200);

        const body = (await exchanged.json()) as { token: string };
        const { token } = body;

        await expect(
          probe(handle.origin, `Bearer ${token}`)
        ).resolves.toHaveProperty("status", 200);

        // The ticket bought exactly one exchange.
        const again = await fetch(`${handle.origin}/api/auth/redeem`, {
          body: "{}",
          headers: {
            authorization: `Bearer ${String(ticket)}`,
            "content-type": "application/json",
          },
          method: "POST",
        });

        expect(again.status).toBe(401);
      } finally {
        await handle.close();
      }
    });
  });

  test("every standalone start mints another ticket and keeps the old token", async () => {
    await withTempDb("aify-start-server-reuse-", async ({ db, dataDir }) => {
      const first = await startOn(db, dataDir);
      const firstLink = await first.signInUrl();

      await first.close();

      const second = await startOn(db, dataDir);
      const secondLink = await second.signInUrl();

      try {
        const firstTicket = new URL(String(firstLink)).searchParams.get(
          "ticket"
        );
        const secondTicket = new URL(String(secondLink)).searchParams.get(
          "ticket"
        );

        // A new ticket does not replace the one issued before it.
        expect(firstTicket).not.toBe(secondTicket);

        const exchanged = await fetch(`${second.origin}/api/auth/redeem`, {
          body: "{}",
          headers: {
            authorization: `Bearer ${String(firstTicket)}`,
            "content-type": "application/json",
          },
          method: "POST",
        });

        // The first run's ticket expired only with its ten minutes, not with the
        // restart.
        expect(exchanged.status).toBe(200);
      } finally {
        await second.close();
      }
    });
  });

  test("a server a parent process started mints a token when asked", async () => {
    await withTempDb("aify-start-server-embedded-", async ({ db, dataDir }) => {
      const handle = await withParentPort(
        async () => await startOn(db, dataDir, { AIFY_MINT_ACCESS_TOKEN: "1" })
      );

      try {
        expect(handle.accessToken).toBeTypeOf("string");

        // A shell that already holds a token is not a device that needs one.
        const silent = await withParentPort(
          async () => await startOn(db, dataDir, {})
        );

        try {
          expect(silent.accessToken).toBeUndefined();
        } finally {
          await silent.close();
        }
      } finally {
        await handle.close();
      }
    });
  });
});
