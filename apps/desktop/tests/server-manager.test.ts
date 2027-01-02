import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import type { ApiServerStatus } from "@workspace/shared/api-status";
import { createServerReadyMessage } from "@workspace/shared/server-ready";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DesktopServer } from "../src/server-manager";

/* oxlint-disable unicorn/prefer-event-target */

class FakeChild extends EventEmitter {
  readonly pid = 1234;
  readonly stderr = new PassThrough();
  /** server 的 stdout 只承载人类日志；测试往里写，验证它被转发进主进程日志。 */
  readonly stdout = new PassThrough();
  killed = false;

  kill(): boolean {
    this.killed = true;
    this.emit("exit", 0);
    return true;
  }

  sendReady(origin: string, accessToken?: string): void {
    this.emit("message", createServerReadyMessage(origin, accessToken));
  }

  crash(code = 1): void {
    this.emit("exit", code);
  }
}

const { fork } = vi.hoisted(() => ({ fork: vi.fn<() => FakeChild>() }));

// @ts-expect-error -- the test only needs `utilityProcess`, not the whole module
vi.mock(import("electron"), () => ({
  utilityProcess: { fork },
}));

const children: FakeChild[] = [];
const servers: DesktopServer[] = [];
const originalMode = process.env.AIFY_SERVER_MODE;
const originalOrigin = process.env.AIFY_API_ORIGIN;

const createServer = (
  statuses: ApiServerStatus[],
  log: (message: string) => void = () => {}
): DesktopServer => {
  const server = new DesktopServer({
    log,
    onStatus: (status) => statuses.push(status),
  });

  servers.push(server);
  return server;
};

const spawnOptions = {
  cwd: process.cwd(),
  entry: process.execPath,
  env: {},
  port: 0,
};

describe("DesktopServer lifecycle", () => {
  beforeEach(() => {
    process.env.AIFY_SERVER_MODE = "owned";
    delete process.env.AIFY_API_ORIGIN;

    children.length = 0;
    fork.mockReset();
    fork.mockImplementation(() => {
      const child = new FakeChild();
      children.push(child);
      return child;
    });
  });

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(async (server) => await server.stop())
    );

    if (originalMode === undefined) {
      delete process.env.AIFY_SERVER_MODE;
    } else {
      process.env.AIFY_SERVER_MODE = originalMode;
    }
    if (originalOrigin === undefined) {
      delete process.env.AIFY_API_ORIGIN;
    } else {
      process.env.AIFY_API_ORIGIN = originalOrigin;
    }
  });

  it("reports starting and ready, then stops the owned child", async () => {
    const statuses: ApiServerStatus[] = [];
    const server = createServer(statuses);
    const started = server.start(spawnOptions);

    await vi.waitFor(() => {
      expect(fork).toHaveBeenCalledOnce();
    });

    const [child] = children;
    child.sendReady("http://127.0.0.1:12345");

    await expect(started).resolves.toBe("http://127.0.0.1:12345");
    expect(statuses).toContainEqual({ state: "starting" });
    expect(statuses).toContainEqual({
      origin: "http://127.0.0.1:12345",
      state: "ready",
    });

    await server.stop();

    expect(child.killed).toBeTruthy();
    expect(statuses.at(-1)).toStrictEqual({ state: "stopped" });
  });

  it("restarts once after an unexpected exit and reports the new origin", async () => {
    const statuses: ApiServerStatus[] = [];
    const server = createServer(statuses);
    const started = server.start(spawnOptions);

    await vi.waitFor(() => {
      expect(fork).toHaveBeenCalledOnce();
    });
    children[0].sendReady("http://127.0.0.1:12345");
    await started;

    children[0].crash(1);

    expect(statuses).toContainEqual({ state: "restarting" });

    await vi.waitFor(
      () => {
        expect(fork).toHaveBeenCalledTimes(2);
      },
      { timeout: 2000 }
    );

    children[1].sendReady("http://127.0.0.1:23456");

    await vi.waitFor(() => {
      expect(server.origin).toBe("http://127.0.0.1:23456");
    });

    expect(statuses).toContainEqual({
      origin: "http://127.0.0.1:23456",
      state: "ready",
    });
  });

  it("attaches to an external server and reports ready", async () => {
    const statuses: ApiServerStatus[] = [];
    const server = createServer(statuses);

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ ok: true, brainId: "aify_br_externalServer0001" })
      );
    vi.stubGlobal("fetch", fetchMock);

    try {
      await expect(server.attach("http://127.0.0.1:18086")).resolves.toBe(
        "http://127.0.0.1:18086"
      );
    } finally {
      vi.unstubAllGlobals();
    }

    expect(statuses.at(-1)).toStrictEqual({
      origin: "http://127.0.0.1:18086",
      state: "ready",
    });
    expect(fork).not.toHaveBeenCalled();
  });

  it("forgets the token of the server it left behind", async () => {
    const server = createServer([]);
    const started = server.start(spawnOptions);

    await vi.waitFor(() => {
      expect(fork).toHaveBeenCalledOnce();
    });

    const [child] = children;
    child.sendReady("http://127.0.0.1:12345", "token-of-the-owned-server");
    await started;

    expect(server.accessToken).toBe("token-of-the-owned-server");

    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          Response.json({ ok: true, brainId: "aify_br_externalServer0002" })
        )
    );

    try {
      await server.attach("http://127.0.0.1:18086");
    } finally {
      vi.unstubAllGlobals();
    }

    // That token was minted by the server this shell no longer talks to. Handing
    // it to the renderer presents it to a server that refuses it.
    expect(server.accessToken).toBeUndefined();
  });

  it("forgets the token of a server that crashed", async () => {
    const server = createServer([]);
    const started = server.start(spawnOptions);

    await vi.waitFor(() => {
      expect(fork).toHaveBeenCalledOnce();
    });
    children[0].sendReady(
      "http://127.0.0.1:12345",
      "token-of-the-crashed-server"
    );
    await started;

    expect(server.accessToken).toBe("token-of-the-crashed-server");

    children[0].crash(1);

    // The replacement server mints its own token. Until it does, a request must
    // not receive the token of the server that died.
    expect(server.accessToken).toBeUndefined();

    await vi.waitFor(
      () => {
        expect(fork).toHaveBeenCalledTimes(2);
      },
      { timeout: 2000 }
    );

    children[1].sendReady(
      "http://127.0.0.1:23456",
      "token-of-the-replacement-server"
    );

    await vi.waitFor(() => {
      expect(server.accessToken).toBe("token-of-the-replacement-server");
    });
  });

  it("forwards child stdout lines to the main process log", async () => {
    const logs: string[] = [];
    const server = createServer([], (message) => logs.push(message));
    const started = server.start(spawnOptions);

    await vi.waitFor(() => {
      expect(fork).toHaveBeenCalledOnce();
    });

    children[0].stdout.write("[api] listening on http://127.0.0.1:12345\n");

    await vi.waitFor(() => {
      expect(logs).toContain("[api] listening on http://127.0.0.1:12345");
    });

    children[0].sendReady("http://127.0.0.1:12345");
    await started;
  });

  it("ignores messages that are not the ready message", async () => {
    const server = createServer([]);
    const started = server.start(spawnOptions);

    await vi.waitFor(() => {
      expect(fork).toHaveBeenCalledOnce();
    });

    children[0].emit("message", { text: "starting", type: "log" });
    children[0].sendReady("http://127.0.0.1:12345");

    await expect(started).resolves.toBe("http://127.0.0.1:12345");
  });

  it("reports an exit that happens before the ready message", async () => {
    const server = createServer([]);
    const started = server.start(spawnOptions);

    await vi.waitFor(() => {
      expect(fork).toHaveBeenCalledOnce();
    });

    const failure = started.then(
      () => "resolved",
      (error: unknown) =>
        error instanceof Error ? error.message : String(error)
    );

    children[0].crash(1);

    await expect(failure).resolves.toMatch(/before sending the ready message/);
  });

  it("reports a timeout when the child sends no ready message", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    try {
      const server = createServer([]);
      const started = server.start(spawnOptions);

      await vi.waitFor(() => {
        expect(fork).toHaveBeenCalledOnce();
      });

      const failure = started.then(
        () => "resolved",
        (error: unknown) =>
          error instanceof Error ? error.message : String(error)
      );

      await vi.advanceTimersByTimeAsync(30_000);
      await expect(failure).resolves.toMatch(/the child sent no ready message/);
    } finally {
      vi.useRealTimers();
    }
  });
});
