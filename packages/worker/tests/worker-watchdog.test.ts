import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";

import { afterAll, afterEach, describe, expect, test } from "vitest";
import { WebSocketServer } from "ws";

import { createWorkerClient } from "../src/client";
import type { WorkerClient } from "../src/client";
import { WORKER_WEBSOCKET_PATH } from "../src/connector";
import { WORKER_PROTOCOL_VERSION } from "../src/protocol";
import type { WorkerHelloResult } from "../src/protocol";
import { createWebSocketTransport } from "../src/transport";
import type { NodeWsLike } from "../src/transport";
import {
  computeFileSha256,
  downloadAndVerifyWorkerBundle,
  startWorkerWatchdog,
  WORKER_BUNDLE_PATH,
  WORKER_BUNDLE_SHA256_PATH,
} from "../src/watchdog";
import type { WatchdogHandle } from "../src/watchdog";

const DIST_BUNDLE = resolvePath(import.meta.dirname, "../dist/worker.mjs");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha256Of(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

async function waitFor<T>(
  read: () => Promise<T | undefined> | T | undefined,
  label: string,
  timeoutMs = 10_000
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined) {
      return value;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
  }
  throw new Error(`Timed out waiting for ${label}`);
}

interface MockBrainServer {
  readonly origin: string;
  readonly connections: {
    readonly client: WorkerClient;
    readonly hello: WorkerHelloResult;
  }[];
  setBundle(bytes: Buffer, advertisedSha256?: string): void;
  close(): Promise<void>;
}

async function startMockBrain(initialBundle: Buffer): Promise<MockBrainServer> {
  let servedBytes = initialBundle;
  let advertisedSha = sha256Of(initialBundle);
  const connections: {
    readonly client: WorkerClient;
    readonly hello: WorkerHelloResult;
  }[] = [];

  const wss = new WebSocketServer({ noServer: true });
  const server: Server = createServer(
    (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            brainId: "aify_br_watchdogTestBrain",
            protocolVersion: WORKER_PROTOCOL_VERSION,
          })
        );
        return;
      }
      if (url.pathname === WORKER_BUNDLE_SHA256_PATH) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            sha256: advertisedSha,
            protocolVersion: WORKER_PROTOCOL_VERSION,
            size: servedBytes.byteLength,
          })
        );
        return;
      }
      if (url.pathname === WORKER_BUNDLE_PATH) {
        res.writeHead(200, {
          "content-type": "application/javascript; charset=utf-8",
          "x-aify-worker-sha256": advertisedSha,
        });
        res.end(servedBytes);
        return;
      }
      res.writeHead(404);
      res.end("not found");
    }
  );

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== WORKER_WEBSOCKET_PATH) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const client = createWorkerClient(
        createWebSocketTransport(ws as unknown as NodeWsLike)
      );
      void client
        .hello()
        .then((hello) => {
          connections.push({ client, hello });
        })
        .catch(() => {
          client.close();
        });
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (addr === null || typeof addr === "string") {
    throw new Error("Expected TCP address");
  }

  return {
    origin: `http://127.0.0.1:${String(addr.port)}`,
    connections,
    setBundle(bytes: Buffer, customSha?: string) {
      servedBytes = bytes;
      advertisedSha = customSha ?? sha256Of(bytes);
    },
    async close() {
      for (const conn of connections) {
        conn.client.close();
      }
      for (const ws of wss.clients) {
        ws.terminate();
      }
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

describe("standalone aify worker watchdog self-update", () => {
  const handles: WatchdogHandle[] = [];
  const servers: MockBrainServer[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      await handles.pop()?.stop();
    }
    while (servers.length > 0) {
      await servers.pop()?.close();
    }
  });

  afterAll(() => {
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects a bundle whose bytes fail SHA-256 verification without touching disk", async () => {
    const dir = makeTempDir("aify-watchdog-sha-");
    const bundlePath = join(dir, "worker.mjs");
    const original = Buffer.from("// original worker\n", "utf-8");
    writeFileSync(bundlePath, original);

    const tampered = Buffer.from("// tampered payload\n", "utf-8");
    const fakeExpectedSha = "a".repeat(64);
    const brain = await startMockBrain(tampered);
    servers.push(brain);
    brain.setBundle(tampered, fakeExpectedSha);

    await expect(
      downloadAndVerifyWorkerBundle({
        brainUrl: brain.origin,
        expectedSha256: fakeExpectedSha,
        destPath: bundlePath,
      })
    ).rejects.toThrow(/SHA-256 verification failed/);

    expect(readFileSync(bundlePath, "utf-8")).toBe("// original worker\n");
  });

  test("detects newer Brain bundle hash, verifies SHA-256, waits for in-flight exec to drain, swaps atomically, and restarts", async () => {
    const dir = makeTempDir("aify-watchdog-drain-");
    const workDir = makeTempDir("aify-watchdog-work-");
    const sessionDir = makeTempDir("aify-watchdog-sess-");
    const baseBundle = readFileSync(DIST_BUNDLE);
    const v1Bytes = Buffer.concat([baseBundle, Buffer.from("\n// v1\n")]);
    const v2Bytes = Buffer.concat([baseBundle, Buffer.from("\n// v2\n")]);
    const v1Sha = sha256Of(v1Bytes);
    const v2Sha = sha256Of(v2Bytes);

    const bundlePath = join(dir, "worker.mjs");
    writeFileSync(bundlePath, v1Bytes, { mode: 0o755 });

    const brain = await startMockBrain(v1Bytes);
    servers.push(brain);

    const updatedEvents: { previousSha256: string; nextSha256: string }[] = [];
    const watchdog = startWorkerWatchdog({
      brainUrl: brain.origin,
      bundlePath,
      childArgs: ["worker", "start", "--brain-url", brain.origin],
      env: {
        ...process.env,
        AIFY_COMPUTER_TOKEN: "test-secret-watchdog-token",
      },
      pollIntervalMs: 0,
      onLog: () => undefined,
      onUpdated: (info) => {
        updatedEvents.push(info);
      },
    });
    handles.push(watchdog);

    const conn1 = await waitFor(
      () => brain.connections[0],
      "v1 worker connected"
    );

    expect({
      sha: conn1.hello.bundleSha256,
      canSelfUpdate: conn1.hello.capabilities.includes("self-update"),
    }).toStrictEqual({
      sha: v1Sha,
      canSelfUpdate: true,
    });

    // Start an in-flight command on v1 that must complete cleanly before restart,
    // and verify the scrubbed Computer Token is never inherited by child commands.
    const sandboxHandle = await conn1.client
      .resolveAdapter("direct", undefined)
      .acquire({ id: "drain-sess", projectDirs: [workDir], sessionDir });

    let tokenCheckOut = "";
    const tokenCheck = await sandboxHandle.sandbox.execFile(
      process.execPath,
      [
        "-e",
        "process.stdout.write(JSON.stringify({ hasTokenEnv: 'AIFY_COMPUTER_TOKEN' in process.env }));",
      ],
      {
        cwd: workDir,
        onData: (channel, chunk) => {
          if (channel === "stdout") {
            tokenCheckOut += chunk.toString("utf-8");
          }
        },
      }
    );
    expect({
      exitCode: tokenCheck.exitCode,
      tokenCheck: JSON.parse(tokenCheckOut),
    }).toStrictEqual({
      exitCode: 0,
      tokenCheck: { hasTokenEnv: false },
    });

    let stdout = "";
    let startedSeen!: () => void;
    const waitStarted = new Promise<void>((resolve) => {
      startedSeen = resolve;
    });

    const execPromise = sandboxHandle.sandbox.execFile(
      process.execPath,
      [
        "-e",
        "process.stdout.write('IN_FLIGHT_START\\n'); setTimeout(() => { process.stdout.write('IN_FLIGHT_DONE\\n'); process.exit(0); }, 350);",
      ],
      {
        cwd: workDir,
        onData: (channel, chunk) => {
          if (channel === "stdout") {
            stdout += chunk.toString("utf-8");
            if (stdout.includes("IN_FLIGHT_START")) {
              startedSeen();
            }
          }
        },
      }
    );

    await waitStarted;

    // Publish v2 on the Brain and trigger manual `worker.update` while the command is still running.
    brain.setBundle(v2Bytes);
    const updateAck = await conn1.client.triggerUpdate(v2Sha);
    expect(updateAck).toStrictEqual({
      accepted: true,
      activeExecCount: 1,
    });

    // The in-flight command must finish completely without being aborted or disconnected.
    const execResult = await execPromise;
    expect({
      exitCode: execResult.exitCode,
      aborted: execResult.aborted,
      stdout,
    }).toStrictEqual({
      exitCode: 0,
      aborted: false,
      stdout: "IN_FLIGHT_START\nIN_FLIGHT_DONE\n",
    });

    // Watchdog swaps to v2 and spawns the upgraded child, which connects reporting v2Sha.
    const conn2 = await waitFor(
      () => brain.connections[1],
      "v2 worker connected after self-update"
    );
    const diskSha = await computeFileSha256(bundlePath);

    expect({
      diskSha,
      reconnectedSha: conn2.hello.bundleSha256,
      updatedEvents,
    }).toStrictEqual({
      diskSha: v2Sha,
      reconnectedSha: v2Sha,
      updatedEvents: [{ previousSha256: v1Sha, nextSha256: v2Sha }],
    });
  });

  test("keeps the running Worker when a served update fails SHA-256 verification", async () => {
    const dir = makeTempDir("aify-watchdog-tamper-loop-");
    const baseBundle = readFileSync(DIST_BUNDLE);
    const v1Bytes = Buffer.concat([baseBundle, Buffer.from("\n// v1\n")]);
    const v2Bytes = Buffer.concat([baseBundle, Buffer.from("\n// v2\n")]);
    const tamperedBytes = Buffer.concat([
      baseBundle,
      Buffer.from("\n// tampered\n"),
    ]);
    const v1Sha = sha256Of(v1Bytes);
    const v2Sha = sha256Of(v2Bytes);
    expect(sha256Of(tamperedBytes)).not.toBe(v2Sha);

    const bundlePath = join(dir, "worker.mjs");
    writeFileSync(bundlePath, v1Bytes, { mode: 0o755 });
    const brain = await startMockBrain(v1Bytes);
    servers.push(brain);

    const logs: string[] = [];
    const updatedEvents: { previousSha256: string; nextSha256: string }[] = [];
    const watchdog = startWorkerWatchdog({
      brainUrl: brain.origin,
      bundlePath,
      childArgs: ["worker", "start", "--brain-url", brain.origin],
      env: { ...process.env, AIFY_COMPUTER_TOKEN: "test-secret-token" },
      pollIntervalMs: 0,
      onLog: (message) => {
        logs.push(message);
      },
      onUpdated: (info) => {
        updatedEvents.push(info);
      },
    });
    handles.push(watchdog);

    const conn1 = await waitFor(
      () => brain.connections[0],
      "v1 worker connected"
    );
    // Advertise the expected v2 digest but serve different bytes.
    brain.setBundle(tamperedBytes, v2Sha);
    const ack = await conn1.client.triggerUpdate(v2Sha);
    expect(ack.accepted).toBeTruthy();

    await waitFor(
      () =>
        logs.some((line) => line.includes("self-update skipped"))
          ? true
          : undefined,
      "watchdog tamper rejection log"
    );
    await new Promise((resolve) => {
      setTimeout(resolve, 250);
    });

    expect({
      diskSha: await computeFileSha256(bundlePath),
      connections: brain.connections.length,
      updatedEvents,
      remainingFiles: readdirSync(dir).filter((name) =>
        name.includes(".update-")
      ),
      loggedVerificationFailure: logs.some((line) =>
        line.includes("SHA-256 verification failed")
      ),
    }).toStrictEqual({
      diskSha: v1Sha,
      connections: 1,
      updatedEvents: [],
      remainingFiles: [],
      loggedVerificationFailure: true,
    });
  });
});
