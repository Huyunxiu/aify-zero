import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";

import { createFakeSandbox } from "@workspace/sandbox";
import type { SandboxAdapter, SandboxPty } from "@workspace/sandbox";
import { describeSandboxContract } from "@workspace/sandbox/testing/contract";
import { afterAll, afterEach, describe, expect, test } from "vitest";
import { WebSocketServer } from "ws";

import { createWorkerClient } from "../src/client";
import {
  decodeWorkerFrame,
  encodeWorkerFrame,
  FRAME_RPC_REQ,
  WORKER_PROTOCOL_VERSION,
} from "../src/protocol";
import { spawnFallbackShellPty } from "../src/pty";
import {
  createInProcessTransportPair,
  createWebSocketTransport,
} from "../src/transport";
import type { NodeWsLike, WebSocketLike } from "../src/transport";
import { createWorkerCore } from "../src/worker-core";

const tempRoots: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

describe("worker protocol and sandbox contracts", () => {
  afterAll(() => {
    for (const dir of tempRoots) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("worker binary frame codec", () => {
    test("round-trips header JSON and raw binary payload without copying corruption", () => {
      const payload = new Uint8Array([0, 1, 127, 128, 254, 255]);
      const encoded = encodeWorkerFrame(
        FRAME_RPC_REQ,
        { id: 42, method: "fs.writeFile", params: { path: "/tmp/a.bin" } },
        payload
      );
      const decoded = decodeWorkerFrame(encoded);
      expect({
        type: decoded.type,
        header: decoded.header,
        payload: [...decoded.payload],
      }).toStrictEqual({
        type: FRAME_RPC_REQ,
        header: {
          id: 42,
          method: "fs.writeFile",
          params: { path: "/tmp/a.bin" },
        },
        payload: [...payload],
      });
    });

    test("rejects frames with an unsupported protocol version", () => {
      const encoded = encodeWorkerFrame(FRAME_RPC_REQ, {
        id: 1,
        method: "worker.ping",
      });
      encoded[0] = WORKER_PROTOCOL_VERSION + 1;
      expect(() => decodeWorkerFrame(encoded)).toThrow(
        /Unsupported worker frame/
      );
    });
  });

  describe("worker in-process contract", () => {
    const cleanups: (() => Promise<void>)[] = [];

    afterEach(async () => {
      while (cleanups.length > 0) {
        const fn = cleanups.pop();
        await fn?.();
      }
    });

    describeSandboxContract({
      name: "worker-in-process",
      create: async () => {
        const root = makeTempDir("aify-worker-inproc-");
        const sessionDir = makeTempDir("aify-worker-inproc-sess-");
        const [brainTransport, workerTransport] =
          createInProcessTransportPair();
        const core = createWorkerCore(workerTransport);
        const client = createWorkerClient(brainTransport);
        const adapter = client.resolveAdapter("direct", undefined);
        const handle = await adapter.acquire({
          id: "contract-inproc",
          projectDirs: [root],
          sessionDir,
        });

        cleanups.push(async () => {
          await handle.dispose?.();
          client.close();
          await core.close();
        });

        return handle.sandbox;
      },
    });
  });

  describe("worker loopback WebSocket contract", () => {
    const cleanups: (() => Promise<void>)[] = [];

    afterEach(async () => {
      while (cleanups.length > 0) {
        const fn = cleanups.pop();
        await fn?.();
      }
    });

    async function openLoopbackPair() {
      const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
      await new Promise<void>((resolve) => {
        wss.once("listening", () => resolve());
      });
      const address = wss.address();
      if (address === null || typeof address === "string") {
        throw new Error("Expected TCP address for loopback WebSocketServer.");
      }

      const serverSocketPromise = new Promise<NodeWsLike>((resolve) => {
        wss.once("connection", (ws) => resolve(ws as unknown as NodeWsLike));
      });

      const clientWs = new WebSocket(`ws://127.0.0.1:${String(address.port)}`);
      clientWs.binaryType = "arraybuffer";
      await new Promise<void>((resolve, reject) => {
        clientWs.addEventListener("open", () => resolve(), { once: true });
        clientWs.addEventListener(
          "error",
          () => reject(new Error("Loopback WS failed to open")),
          { once: true }
        );
      });

      const serverWs = await serverSocketPromise;
      const workerCore = createWorkerCore(
        createWebSocketTransport(clientWs as unknown as WebSocketLike)
      );
      const workerClient = createWorkerClient(
        createWebSocketTransport(serverWs)
      );

      const closeAll = async (): Promise<void> => {
        workerClient.close();
        await workerCore.close();
        await new Promise<void>((resolve) => {
          wss.close(() => resolve());
        });
      };

      cleanups.push(closeAll);
      return { workerClient, workerCore };
    }

    describeSandboxContract({
      name: "worker-loopback-ws",
      create: async () => {
        const root = makeTempDir("aify-worker-ws-");
        const sessionDir = makeTempDir("aify-worker-ws-sess-");
        const { workerClient } = await openLoopbackPair();
        const adapter = workerClient.resolveAdapter("direct", undefined);
        const handle = await adapter.acquire({
          id: "contract-ws",
          projectDirs: [root],
          sessionDir,
        });
        cleanups.push(async () => {
          await handle.dispose?.();
        });
        return handle.sandbox;
      },
    });

    test("negotiates worker.hello, worker.ping, validateDir, and interactive PTY over loopback WebSocket", async () => {
      const root = makeTempDir("aify-worker-pty-");
      const sessionDir = makeTempDir("aify-worker-pty-sess-");
      const { workerClient } = await openLoopbackPair();

      const hello = await workerClient.hello();
      const pong = await workerClient.ping();
      const valid = await workerClient.validateDir(root);
      const invalid = await workerClient.validateDir("relative/path");

      expect({
        protocolVersion: hello.protocolVersion,
        hasDirect: hello.supportedIsolationTiers.includes("direct"),
        hasShells: hello.shells.length > 0,
        pongOk: pong.ok,
        validDir: valid.valid && valid.isDirectory === true,
        invalidDir: invalid.valid,
      }).toStrictEqual({
        protocolVersion: WORKER_PROTOCOL_VERSION,
        hasDirect: true,
        hasShells: true,
        pongOk: true,
        validDir: true,
        invalidDir: false,
      });

      const handle = await workerClient
        .resolveAdapter("direct", undefined)
        .acquire({
          id: "pty-ws",
          projectDirs: [root],
          sessionDir,
        });
      cleanups.push(async () => {
        await handle.dispose?.();
      });

      const openPty = handle.sandbox.openPty?.bind(handle.sandbox);
      expect(openPty).toBeDefined();
      const pty = await openPty!({
        cols: 80,
        rows: 24,
        cwd: root,
      });

      let collected = "";
      const marker = "WORKER_PTY_OK_12345";
      const sawMarker = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(
            new Error(`Timed out waiting for PTY output; got: ${collected}`)
          );
        }, 10_000);
        pty.onData((chunk) => {
          collected += chunk.toString("utf-8");
          if (collected.includes(marker)) {
            clearTimeout(timer);
            resolve();
          }
        });
      });

      pty.resize(100, 30);
      pty.write(new TextEncoder().encode(`echo ${marker}\n`));
      await sawMarker;

      const exited = new Promise<number>((resolve) => {
        pty.onExit(({ exitCode }) => resolve(exitCode));
      });
      pty.write(new TextEncoder().encode("exit 0\n"));
      const code = await exited;
      expect(code).toBe(0);
    });
  });

  describe("worker lifecycle, fallback PTY, and CLI entrypoint regressions", () => {
    test("disposes in-flight sandbox handles and kills in-flight PTYs when transport closes before settlement", async () => {
      const root = makeTempDir("aify-worker-race-");
      const sessionDir = makeTempDir("aify-worker-race-sess-");

      let releaseAcquire!: () => void;
      const acquireStarted = new Promise<void>((resolve) => {
        releaseAcquire = resolve;
      });
      let finishAcquire!: () => void;
      const acquireGate = new Promise<void>((resolve) => {
        finishAcquire = resolve;
      });
      let disposedSandbox = false;

      const slowAdapter: SandboxAdapter = {
        name: "slow-test-adapter",
        async acquire() {
          releaseAcquire();
          await acquireGate;
          return {
            sandbox: createFakeSandbox({ cwd: root }),
            dispose() {
              disposedSandbox = true;
              return Promise.resolve();
            },
          };
        },
      };

      const [brainT1, workerT1] = createInProcessTransportPair();
      const core1 = createWorkerCore(workerT1, {
        resolveAdapter: () => slowAdapter,
      });
      const client1 = createWorkerClient(brainT1);

      const acquirePromise = client1
        .resolveAdapter("direct", undefined)
        .acquire({ id: "race-1", projectDirs: [root], sessionDir })
        .catch(() => "rejected");

      await acquireStarted;
      await core1.close();
      finishAcquire();
      const acquireOutcome = await acquirePromise;

      // Test in-flight pty.open close kills the newly spawned PTY.
      let ptySpawnStarted!: () => void;
      const ptyStarted = new Promise<void>((resolve) => {
        ptySpawnStarted = resolve;
      });
      let finishPty!: () => void;
      const ptyGate = new Promise<void>((resolve) => {
        finishPty = resolve;
      });
      let ptyKilled = false;

      const [brainT2, workerT2] = createInProcessTransportPair();
      const core2 = createWorkerCore(workerT2, {
        spawnPty: async () => {
          ptySpawnStarted();
          await ptyGate;
          const fakePty: SandboxPty = {
            pid: 9999,
            write: () => undefined,
            resize: () => undefined,
            pause: () => undefined,
            resume: () => undefined,
            kill: () => {
              ptyKilled = true;
            },
            onData: () => ({ dispose: () => undefined }),
            onExit: () => ({ dispose: () => undefined }),
          };
          return fakePty;
        },
      });
      const client2 = createWorkerClient(brainT2);
      const handle2 = await client2
        .resolveAdapter("direct", undefined)
        .acquire({ id: "race-2", projectDirs: [root], sessionDir });

      const ptyPromise = handle2.sandbox.openPty!({
        cols: 80,
        rows: 24,
        cwd: root,
      }).catch(() => "rejected");

      await ptyStarted;
      await core2.close();
      finishPty();
      const ptyOutcome = await ptyPromise;
      await new Promise<void>((resolve) => {
        setTimeout(() => {
          resolve();
        }, 10);
      });

      expect({
        acquireOutcome,
        disposedSandbox,
        ptyOutcome,
        ptyKilled,
      }).toStrictEqual({
        acquireOutcome: "rejected",
        disposedSandbox: true,
        ptyOutcome: "rejected",
        ptyKilled: true,
      });
    });

    test("fallback PTY emits a clean non-zero exit on spawn error instead of crashing the Worker", async () => {
      const root = makeTempDir("aify-worker-fallback-pty-");
      const pty = spawnFallbackShellPty(
        "/nonexistent-aify-worker-shell-binary",
        [],
        root,
        {}
      );
      const exitCode = await new Promise<number>((resolve) => {
        pty.onExit((event) => resolve(event.exitCode));
      });
      expect(exitCode).toBe(1);
    });

    test("invokes CLI via bin/aify.mjs and via a symlinked dist/worker.mjs", () => {
      const workerPkgDir = resolvePath(import.meta.dirname, "..");
      const binPath = resolvePath(workerPkgDir, "bin/aify.mjs");
      const bundlePath = resolvePath(workerPkgDir, "dist/worker.mjs");
      const linkDir = makeTempDir("aify-worker-symlink-");
      const linkedBundle = join(linkDir, "linked-worker.mjs");
      symlinkSync(bundlePath, linkedBundle);

      const binOut = execFileSync(process.execPath, [binPath, "--help"], {
        encoding: "utf-8",
      });
      const linkOut = execFileSync(process.execPath, [linkedBundle, "--help"], {
        encoding: "utf-8",
      });

      expect({
        binHasJoin: binOut.includes("aify worker join"),
        linkHasJoin: linkOut.includes("aify worker join"),
      }).toStrictEqual({
        binHasJoin: true,
        linkHasJoin: true,
      });
    });
  });
});
