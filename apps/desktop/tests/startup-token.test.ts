/**
 * What the shell asks for when it holds no Access Token of its own.
 *
 * The server mints a token only while its database holds none, so a shell that
 * lost its copy has nothing to present: the window shows the sign-in wall and the
 * outbox upgrade answers 401. These cases pin the request that recovers it.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  auth_api_key_table,
  closeDb,
  createDb,
  migrateDb,
} from "@workspace/db";
import { createServerRuntime } from "@workspace/server/runtime";
import { startServer } from "@workspace/server/serve";
import {
  MINT_ACCESS_TOKEN_ENV,
  SHELL_ACCESS_TOKEN_ENV,
} from "@workspace/shared/constants";
import { describe, expect, test } from "vitest";
import NodeWebSocket from "ws";

import { resolveRendererToken } from "../src/renderer-token";
import { startupTokenEnvironment } from "../src/startup-token";

/** Upgrade one connection with no credential and report the status it got. */
const upgradeStatus = (origin: string, token?: string): Promise<number> =>
  new Promise((resolve, reject) => {
    const address = `${origin.replace("http", "ws")}/api/ws`;
    const socket =
      token === undefined
        ? new NodeWebSocket(address)
        : new NodeWebSocket(address, ["bearer", token]);

    socket.on("unexpected-response", (_request, response) => {
      resolve(response.statusCode ?? 0);
    });
    socket.on("open", () => {
      socket.close();
      resolve(200);
    });
    socket.on("error", reject);
  });

/** Status of one authenticated call against a running server. */
const probeStatus = async (origin: string, token: string): Promise<number> => {
  const response = await fetch(`${origin}/api/rpc/lang`, {
    body: "{}",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    method: "POST",
  });

  return response.status;
};

describe(startupTokenEnvironment, () => {
  test("asks for a token while the shell holds none", () => {
    expect(startupTokenEnvironment()).toStrictEqual({
      [MINT_ACCESS_TOKEN_ENV]: "1",
    });
  });

  test("carries the token the shell keeps, so the server can check it", () => {
    expect(startupTokenEnvironment("kept")).toStrictEqual({
      [SHELL_ACCESS_TOKEN_ENV]: "kept",
    });
  });
});

/**
 * Run one start with a parent process present.
 *
 * Only a server a parent owns mints an Access Token; a standalone one prints a
 * Sign-in Ticket instead.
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

describe("a shell that lost its token", () => {
  test("gets one on a database that already holds tokens", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "aify-startup-token-"));
    const dataDir = path.join(dir, "data");
    const db = createDb({ url: `file:${path.join(dir, "app.db")}` });

    await migrateDb(db);

    const start = async (storedToken?: string) =>
      await withParentPort(
        async () =>
          await startServer({
            db,
            dataDir,
            host: "127.0.0.1",
            migrate: false,
            webRoot: null,
            env: {
              AIFY_API_PORT: "0",
              ...startupTokenEnvironment(storedToken),
            },
          })
      );

    const first = await start();

    await first.close();

    const second = await start();

    try {
      // The database already held a token, so only the request mints another.
      expect(second.accessToken).toBeTypeOf("string");

      const token = await resolveRendererToken({
        accessToken: () => second.accessToken,
        rememberToken: () => {},
        storedToken: () => {},
        waitForServer: () => Promise.resolve(),
      });

      // Symptom one: the window had nothing to present, so it showed the wall.
      expect(token).toBeTypeOf("string");

      // Symptom two: the outbox upgrade answered 401 with no credential.
      await expect(upgradeStatus(second.origin)).resolves.toBe(401);

      if (token === undefined) {
        throw new Error("the shell received no Access Token");
      }

      await expect(upgradeStatus(second.origin, token)).resolves.toBe(200);
    } finally {
      await second.close();
      closeDb(db);
      rmSync(dir, { force: true, recursive: true });
    }
  });
});

describe("a shell whose stored token the server refuses", () => {
  test("comes up with a credential it can use", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "aify-startup-refused-"));
    const dataDir = path.join(dir, "data");
    const db = createDb({ url: `file:${path.join(dir, "app.db")}` });

    await migrateDb(db);

    const start = async (storedToken?: string) =>
      await withParentPort(
        async () =>
          await startServer({
            db,
            dataDir,
            env: {
              AIFY_API_PORT: "0",
              ...startupTokenEnvironment(storedToken),
            },
            host: "127.0.0.1",
            migrate: false,
            webRoot: null,
          })
      );

    // The first run asks, and this is the token the shell keeps on disk.
    const first = await start();
    const storedToken = first.accessToken;

    await first.close();

    if (storedToken === undefined) {
      throw new Error("the first run minted nothing");
    }

    // That device is revoked, and another device still holds a token: the
    // database is not empty, so the server has no reason of its own to mint.
    const [row] = await db
      .select({ id: auth_api_key_table.id })
      .from(auth_api_key_table);
    const runtime = createServerRuntime({ dataDir, db, env: {} });

    await runtime.auth.revokeAccessToken(row.id);
    await runtime.auth.mintAccessToken("phone");
    await runtime.stop();

    // The next run finds a token on disk, so it asks for nothing.
    const second = await start(storedToken);

    try {
      const token = await resolveRendererToken({
        accessToken: () => second.accessToken,
        rememberToken: () => {},
        storedToken: () => storedToken,
        waitForServer: () => Promise.resolve(),
      });

      expect(token).toBeTypeOf("string");

      // The symptom: the window presents a credential the server refuses, so it
      // shows the sign-in wall and the outbox upgrade answers 401.
      await expect(probeStatus(second.origin, String(token))).resolves.toBe(
        200
      );
      await expect(upgradeStatus(second.origin, String(token))).resolves.toBe(
        200
      );
    } finally {
      await second.close();
      closeDb(db);
      rmSync(dir, { force: true, recursive: true });
    }
  });
});

describe("a shell whose stored token still works", () => {
  test("asks for nothing, so a launch adds no device", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "aify-startup-live-"));
    const dataDir = path.join(dir, "data");
    const db = createDb({ url: `file:${path.join(dir, "app.db")}` });

    await migrateDb(db);

    const start = async (storedToken?: string) =>
      await withParentPort(
        async () =>
          await startServer({
            db,
            dataDir,
            env: {
              AIFY_API_PORT: "0",
              ...startupTokenEnvironment(storedToken),
            },
            host: "127.0.0.1",
            migrate: false,
            webRoot: null,
          })
      );

    const first = await start();
    const storedToken = first.accessToken;

    await first.close();

    if (storedToken === undefined) {
      throw new Error("the first run minted nothing");
    }

    const rowsBefore = await db.select().from(auth_api_key_table);
    const second = await start(storedToken);

    try {
      // The server accepted the carried token, so it minted nothing.
      expect(second.accessToken).toBeUndefined();
      await expect(probeStatus(second.origin, storedToken)).resolves.toBe(200);
      await expect(upgradeStatus(second.origin, storedToken)).resolves.toBe(
        200
      );

      // One launch, one row: a launch that mints every time would grow the list
      // by a device nobody can name.
      const rowsAfter = await db.select().from(auth_api_key_table);

      expect(rowsAfter).toHaveLength(rowsBefore.length);
    } finally {
      await second.close();
      closeDb(db);
      rmSync(dir, { force: true, recursive: true });
    }
  });
});
