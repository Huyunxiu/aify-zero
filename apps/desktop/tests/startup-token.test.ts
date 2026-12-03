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

import { closeDb, createDb, migrateDb } from "@workspace/db";
import { startServer } from "@workspace/server/serve";
import { MINT_ACCESS_TOKEN_ENV } from "@workspace/shared/constants";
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

describe(startupTokenEnvironment, () => {
  test("asks for a token while the shell holds none", () => {
    expect(startupTokenEnvironment()).toStrictEqual({
      [MINT_ACCESS_TOKEN_ENV]: "1",
    });
  });

  test("asks for nothing once the shell keeps one", () => {
    expect(startupTokenEnvironment("kept")).toStrictEqual({});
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
