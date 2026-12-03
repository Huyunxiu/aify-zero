/**
 * The application channel, end to end.
 *
 * It starts a real HTTP server and connects a real `ws` client, so
 * authentication, upgrade, and frame traffic all share one path with no double.
 */
import type { Server } from "node:http";

import { serve } from "@hono/node-server";
import { WS_AUTH_SUBPROTOCOL } from "@workspace/shared/constants";
import { frameText } from "@workspace/shared/ws-frame";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import NodeWebSocket from "ws";

import { attachWebSocket } from "../src/ws";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

interface Running {
  readonly origin: string;
  stop: () => Promise<void>;
}

/** One migrated database and one credential, shared by the cases below. */
let testServer: TestServer;

/** 起一个只服务测试 app 的进程内 server，避开数据库和迁移。 */
const start = async (): Promise<Running> => {
  const { server, port } = await new Promise<{
    server: ReturnType<typeof serve>;
    port: number;
  }>((resolve) => {
    const created = serve(
      { fetch: testServer.app.fetch, hostname: "127.0.0.1", port: 0 },
      (info) => {
        resolve({ port: info.port, server: created });
      }
    );
  });

  const http = server as unknown as Server;
  const closeWebSocket = attachWebSocket(http, { runtime: testServer.runtime });

  return {
    origin: `http://127.0.0.1:${String(port)}`,
    stop: async () => {
      await closeWebSocket();
      await new Promise<void>((resolve, reject) => {
        http.close((error) => {
          if (error) {
            reject(error);

            return;
          }

          resolve();
        });
      });
    },
  };
};

/**
 * Upgrade one connection.
 *
 * A token rides as the Access Token subprotocol, the only carrier a browser
 * offers. No token means a bare upgrade.
 */
const connect = (
  origin: string,
  path: string,
  token?: string
): Promise<NodeWebSocket> =>
  new Promise((resolve, reject) => {
    const url = `${origin.replace("http", "ws")}${path}`;
    const websocket =
      token === undefined
        ? new NodeWebSocket(url)
        : new NodeWebSocket(url, [WS_AUTH_SUBPROTOCOL, token]);

    websocket.once("open", () => {
      resolve(websocket);
    });
    websocket.once("error", reject);
  });

/** 等下一帧并解析成 JSON。 */
const nextMessage = (websocket: NodeWebSocket): Promise<unknown> =>
  new Promise((resolve, reject) => {
    websocket.once("message", (data) => {
      try {
        resolve(JSON.parse(frameText(data)));
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    websocket.once("error", reject);
  });

/** 等到连接关闭，返回关闭码。 */
const nextClose = (websocket: NodeWebSocket): Promise<number> =>
  new Promise((resolve) => {
    websocket.once("close", (code: number) => {
      resolve(code);
    });
  });

describe("websocket channel", () => {
  beforeAll(async () => {
    testServer = await createTestServer("aify-websocket-");
  });

  afterAll(async () => {
    await testServer.close();
  });
  test("the channel answers world to hello", async () => {
    const { origin, stop } = await start();

    try {
      const websocket = await connect(origin, "/api/ws", testServer.token);

      websocket.send(JSON.stringify({ type: "hello" }));

      await expect(nextMessage(websocket)).resolves.toStrictEqual({
        type: "world",
      });

      websocket.close();
    } finally {
      await stop();
    }
  });

  test("the channel reports an unsupported type", async () => {
    const { origin, stop } = await start();

    try {
      const websocket = await connect(origin, "/api/ws", testServer.token);

      websocket.send(JSON.stringify({ type: "nope" }));

      await expect(nextMessage(websocket)).resolves.toMatchObject({
        type: "error",
      });

      websocket.close();
    } finally {
      await stop();
    }
  });

  test("the channel closes on a malformed message", async () => {
    const { origin, stop } = await start();

    try {
      const websocket = await connect(origin, "/api/ws", testServer.token);
      const closed = nextClose(websocket);

      websocket.send("not json");

      await expect(closed).resolves.toBe(1008);
    } finally {
      await stop();
    }
  });

  test("refuses an upgrade without a token", async () => {
    const { origin, stop } = await start();

    try {
      await expect(connect(origin, "/api/ws")).rejects.toThrow(/401/);
    } finally {
      await stop();
    }
  });

  test("accepts a token carried as a subprotocol", async () => {
    const { origin, stop } = await start();

    try {
      const websocket = await connect(origin, "/api/ws", testServer.token);
      // The browser aborts the handshake unless the server echoes one of the
      // offered protocols, so the echo is part of the contract.
      expect(websocket.protocol).toBe(WS_AUTH_SUBPROTOCOL);
      websocket.close();
    } finally {
      await stop();
    }
  });

  test("refuses a token carried in the query string", async () => {
    const { origin, stop } = await start();

    try {
      // The address reaches logs and history, so it never carries a credential.
      await expect(
        connect(origin, `/api/ws?token=${testServer.token}`)
      ).rejects.toThrow(/401/);
    } finally {
      await stop();
    }
  });

  test("refuses a token that was never minted", async () => {
    const { origin, stop } = await start();

    try {
      await expect(
        connect(origin, "/api/ws", "not-the-token-not-the-token")
      ).rejects.toThrow(/401/);
    } finally {
      await stop();
    }
  });

  test("refuses a token the Operator revoked", async () => {
    const { origin, stop } = await start();

    try {
      const device = await testServer.client.auth.mintToken({
        name: "revoked-phone",
      });

      const socket = await connect(origin, "/api/ws", device.token);

      socket.close();

      await testServer.client.auth.revokeToken({ id: device.id });

      // The same rule as HTTP: revocation takes effect on the next upgrade.
      await expect(connect(origin, "/api/ws", device.token)).rejects.toThrow(
        /401/
      );
    } finally {
      await stop();
    }
  });

  test("refuses a path without a protocol", async () => {
    const { origin, stop } = await start();

    try {
      await expect(
        connect(origin, "/api/unknown", testServer.token)
      ).rejects.toThrow(/404/);
      // RPC runs over HTTP, not on this channel.
      await expect(
        connect(origin, "/api/rpc/ws", testServer.token)
      ).rejects.toThrow(/404/);
    } finally {
      await stop();
    }
  });
});
