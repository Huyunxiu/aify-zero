import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SandboxExecDisconnectedError } from "@workspace/sandbox";
import { afterAll, afterEach, describe, expect, test } from "vitest";
import { WebSocketServer } from "ws";

import { createWorkerClient, handshakeWorkerTransport } from "../src/client";
import { ExecOutputBuffer } from "../src/exec-buffer";
import {
  decodeWorkerFrame,
  encodeWorkerFrame,
  FRAME_RPC_REQ,
  FRAME_RPC_RES,
  negotiateWorkerHandshake,
  WORKER_PROTOCOL_VERSION,
  WorkerProtocolVersionError,
} from "../src/protocol";
import type { WorkerTransport } from "../src/protocol";
import {
  createInProcessTransportPair,
  createWebSocketTransport,
} from "../src/transport";
import type { NodeWsLike, WebSocketLike } from "../src/transport";
import { createWorkerRuntime } from "../src/worker-core";
import type { WorkerRuntime } from "../src/worker-core";

const tempRoots: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

async function waitForGone(pid: number, timeoutMs = 2000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }
  return false;
}

async function openLoopbackWsServer() {
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => {
    wss.once("listening", () => resolve());
  });
  const address = wss.address();
  if (address === null || typeof address === "string") {
    throw new Error("Expected TCP address for loopback WebSocketServer.");
  }
  const url = `ws://127.0.0.1:${String(address.port)}`;

  const connectPair = async () => {
    const serverSocketPromise = new Promise<NodeWsLike>((resolve) => {
      wss.once("connection", (ws) => resolve(ws as unknown as NodeWsLike));
    });
    const clientWs = new WebSocket(url);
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
    return {
      brainTransport: createWebSocketTransport(serverWs),
      workerTransport: createWebSocketTransport(
        clientWs as unknown as WebSocketLike
      ),
      dropSocket: () => {
        (serverWs as unknown as { terminate(): void }).terminate();
        clientWs.close();
      },
    };
  };

  return {
    connectPair,
    close: async () => {
      for (const client of wss.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
    },
  };
}

describe("resumable Worker execution, rolling buffer, and protocol negotiation", () => {
  const cleanups: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn?.();
    }
  });

  afterAll(() => {
    for (const dir of tempRoots) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("ExecOutputBuffer preserves byte offsets across interleaved streams and bounds rolling memory", () => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const buffer = new ExecOutputBuffer(10);

    const a = buffer.append("stdout", encoder.encode("01234"));
    const b = buffer.append("stderr", encoder.encode("56789"));
    // Reading from mid-chunk offset 3 returns "34" (stdout) + "56789" (stderr).
    const midRead = buffer.readFrom(3);

    // Appending 4 more bytes evicts the oldest 4 bytes ("0123"), advancing oldestAvailableByte to 4.
    const c = buffer.append("stdout", encoder.encode("ABCD"));
    const afterEvict = buffer.readFrom(0);

    expect({
      a,
      b,
      c,
      midChunks: midRead.chunks.map((chunk) => ({
        channel: chunk.channel,
        offset: chunk.offset,
        text: decoder.decode(chunk.data),
      })),
      midTruncated: midRead.truncatedBytes,
      oldestAfterEvict: buffer.oldestAvailableByte,
      bufferedBytes: buffer.bufferedBytes,
      totalBytes: buffer.totalBytes,
      evictedTruncated: afterEvict.truncatedBytes,
      evictedText: afterEvict.chunks
        .map((chunk) => decoder.decode(chunk.data))
        .join(""),
    }).toStrictEqual({
      a: { offset: 0, nextOffset: 5 },
      b: { offset: 5, nextOffset: 10 },
      c: { offset: 10, nextOffset: 14 },
      midChunks: [
        { channel: "stdout", offset: 3, text: "34" },
        { channel: "stderr", offset: 5, text: "56789" },
      ],
      midTruncated: 0,
      oldestAfterEvict: 4,
      bufferedBytes: 10,
      totalBytes: 14,
      evictedTruncated: 4,
      evictedText: "456789ABCD",
    });
  });

  test("resumes an in-flight command over loopback WebSocket with zero lost stdout/stderr bytes", async () => {
    const root = makeTempDir("aify-resume-live-");
    const sessionDir = makeTempDir("aify-resume-live-sess-");
    const wsServer = await openLoopbackWsServer();
    const runtime: WorkerRuntime = createWorkerRuntime();
    cleanups.push(async () => {
      await runtime.shutdown();
      await wsServer.close();
    });

    const firstConn = await wsServer.connectPair();
    runtime.attach(firstConn.workerTransport);
    const client = createWorkerClient(firstConn.brainTransport, {
      disconnectGraceMs: 10_000,
    });
    cleanups.push(() => {
      client.close();
      return Promise.resolve();
    });

    const handle = await client
      .resolveAdapter("direct", undefined)
      .acquire({ id: "resume-live", projectDirs: [root], sessionDir });

    let stdout = "";
    let stderr = "";
    let sawFirstChunk!: () => void;
    const firstChunkReady = new Promise<void>((resolve) => {
      sawFirstChunk = resolve;
    });

    const script = [
      "process.stdout.write('PART1_OUT\\n');",
      "process.stderr.write('PART1_ERR\\n');",
      "setTimeout(() => {",
      "  process.stdout.write('PART2_OUT_DURING_DROP\\n');",
      "  process.stderr.write('PART2_ERR_DURING_DROP\\n');",
      "}, 120);",
      "setTimeout(() => {",
      "  process.stdout.write('PART3_OUT_AFTER_RECONNECT\\n');",
      "  process.exit(0);",
      "}, 350);",
    ].join(" ");

    const execPromise = handle.sandbox.execFile(
      process.execPath,
      ["-e", script],
      {
        cwd: root,
        onData: (channel, chunk) => {
          const text = chunk.toString("utf-8");
          if (channel === "stdout") {
            stdout += text;
          } else {
            stderr += text;
          }
          if (stdout.includes("PART1_OUT") && stderr.includes("PART1_ERR")) {
            sawFirstChunk();
          }
        },
      }
    );

    await firstChunkReady;
    // Drop the loopback WebSocket while PART2 is about to print.
    firstConn.dropSocket();

    // Wait until PART2 has buffered on the Worker while disconnected.
    await new Promise((resolve) => {
      setTimeout(resolve, 220);
    });
    expect(runtime.activeExecCount).toBe(1);

    // Reconnect a brand-new loopback WebSocket to the same WorkerRuntime.
    const secondConn = await wsServer.connectPair();
    runtime.attach(secondConn.workerTransport);
    const hello = await handshakeWorkerTransport(secondConn.brainTransport);
    expect(hello.capabilities).toContain("exec-resume");
    client.attachTransport(secondConn.brainTransport);

    const result = await execPromise;
    expect({
      exitCode: result.exitCode,
      aborted: result.aborted,
      timedOut: result.timedOut,
      stdout,
      stderr,
    }).toStrictEqual({
      exitCode: 0,
      aborted: false,
      timedOut: false,
      stdout: "PART1_OUT\nPART2_OUT_DURING_DROP\nPART3_OUT_AFTER_RECONNECT\n",
      stderr: "PART1_ERR\nPART2_ERR_DURING_DROP\n",
    });

    // Subsequent sandbox reads on the same Sandbox handle continue working over the new socket.
    await handle.sandbox.writeFile("after-resume.txt", "ok");
    await expect(handle.sandbox.readFile("after-resume.txt")).resolves.toBe(
      "ok"
    );
  });

  test("replays remaining output and exit code when the command finishes while disconnected", async () => {
    const root = makeTempDir("aify-resume-done-");
    const sessionDir = makeTempDir("aify-resume-done-sess-");
    const wsServer = await openLoopbackWsServer();
    const runtime = createWorkerRuntime();
    cleanups.push(async () => {
      await runtime.shutdown();
      await wsServer.close();
    });

    const firstConn = await wsServer.connectPair();
    runtime.attach(firstConn.workerTransport);
    const client = createWorkerClient(firstConn.brainTransport, {
      disconnectGraceMs: 10_000,
    });
    cleanups.push(() => {
      client.close();
      return Promise.resolve();
    });

    const handle = await client
      .resolveAdapter("direct", undefined)
      .acquire({ id: "resume-done", projectDirs: [root], sessionDir });

    let stdout = "";
    let sawBeforeDrop!: () => void;
    const beforeDrop = new Promise<void>((resolve) => {
      sawBeforeDrop = resolve;
    });

    const execPromise = handle.sandbox.execFile(
      process.execPath,
      [
        "-e",
        "process.stdout.write('BEFORE\\n'); setTimeout(() => { process.stdout.write('FINISHED_WHILE_OFFLINE\\n'); process.exit(7); }, 100);",
      ],
      {
        cwd: root,
        onData: (channel, chunk) => {
          if (channel === "stdout") {
            stdout += chunk.toString("utf-8");
            if (stdout.includes("BEFORE")) {
              sawBeforeDrop();
            }
          }
        },
      }
    );

    await beforeDrop;
    firstConn.dropSocket();

    // Wait for the command to finish completely on the Worker while offline.
    await expect(runtime.waitForIdle(5000)).resolves.toBeTruthy();

    const secondConn = await wsServer.connectPair();
    runtime.attach(secondConn.workerTransport);
    client.attachTransport(secondConn.brainTransport);

    const result = await execPromise;
    expect({
      exitCode: result.exitCode,
      stdout,
    }).toStrictEqual({
      exitCode: 7,
      stdout: "BEFORE\nFINISHED_WHILE_OFFLINE\n",
    });
  });

  test("fails closed instead of silently dropping bytes when replay truncates during disconnect", async () => {
    const root = makeTempDir("aify-resume-truncated-");
    const sessionDir = makeTempDir("aify-resume-truncated-sess-");
    const wsServer = await openLoopbackWsServer();
    const runtime = createWorkerRuntime({ maxExecBufferBytes: 16 });
    cleanups.push(async () => {
      await runtime.shutdown();
      await wsServer.close();
    });

    const firstConn = await wsServer.connectPair();
    runtime.attach(firstConn.workerTransport);
    const client = createWorkerClient(firstConn.brainTransport, {
      disconnectGraceMs: 10_000,
    });
    cleanups.push(() => {
      client.close();
      return Promise.resolve();
    });

    const handle = await client
      .resolveAdapter("direct", undefined)
      .acquire({ id: "resume-truncated", projectDirs: [root], sessionDir });
    const pidFile = join(root, "truncated-child.pid");
    const script = [
      `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
      "process.stdout.write('A');",
      "setTimeout(() => { process.stdout.write('B'.repeat(100)); }, 120);",
      "setTimeout(() => {}, 30000);",
    ].join(" ");

    let received = "";
    let sawFirst!: () => void;
    const firstChunk = new Promise<void>((resolve) => {
      sawFirst = resolve;
    });

    const execPromise = handle.sandbox.execFile(
      process.execPath,
      ["-e", script],
      {
        cwd: root,
        onData: (_channel, chunk) => {
          received += chunk.toString("utf-8");
          if (received.includes("A")) {
            sawFirst();
          }
        },
      }
    );
    // Avoid an unhandled rejection before the assertion attaches.
    execPromise.catch(() => undefined);

    await firstChunk;
    firstConn.dropSocket();
    await new Promise((resolve) => {
      setTimeout(resolve, 250);
    });

    const secondConn = await wsServer.connectPair();
    runtime.attach(secondConn.workerTransport);
    client.attachTransport(secondConn.brainTransport);

    await expect(execPromise).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof SandboxExecDisconnectedError &&
        error.receivedBytes === 1 &&
        /truncated|jumped/u.test(error.message)
    );
    expect(received).toBe("A");

    const childPid = Number.parseInt(readFileSync(pidFile, "utf-8").trim(), 10);
    expect(Number.isFinite(childPid)).toBeTruthy();
    await expect(waitForGone(childPid, 5000)).resolves.toBeTruthy();
  });

  test("settles as SandboxExecDisconnectedError when disconnect exceeds grace window or Worker restarts", async () => {
    const root = makeTempDir("aify-resume-timeout-");
    const sessionDir = makeTempDir("aify-resume-timeout-sess-");
    const wsServer = await openLoopbackWsServer();
    const runtime1 = createWorkerRuntime();
    const runtime2 = createWorkerRuntime();
    cleanups.push(async () => {
      await runtime1.shutdown();
      await runtime2.shutdown();
      await wsServer.close();
    });

    // Case 1: Grace window expires without reconnection.
    const conn1 = await wsServer.connectPair();
    runtime1.attach(conn1.workerTransport);
    const client1 = createWorkerClient(conn1.brainTransport, {
      disconnectGraceMs: 120,
    });
    cleanups.push(() => {
      client1.close();
      return Promise.resolve();
    });

    const handle1 = await client1
      .resolveAdapter("direct", undefined)
      .acquire({ id: "grace-expire", projectDirs: [root], sessionDir });

    let sawChunk!: () => void;
    const chunkReady = new Promise<void>((resolve) => {
      sawChunk = resolve;
    });

    const exec1 = handle1.sandbox.execFile(
      process.execPath,
      ["-e", "process.stdout.write('START'); setTimeout(() => {}, 10000);"],
      {
        cwd: root,
        onData: () => {
          sawChunk();
        },
      }
    );

    await chunkReady;
    conn1.dropSocket();

    await expect(exec1).rejects.toBeInstanceOf(SandboxExecDisconnectedError);

    // Case 2: Reconnects to a fresh WorkerRuntime (simulating Worker restart -> found: false).
    const conn2 = await wsServer.connectPair();
    runtime1.attach(conn2.workerTransport);
    const client2 = createWorkerClient(conn2.brainTransport, {
      disconnectGraceMs: 10_000,
    });
    cleanups.push(() => {
      client2.close();
      return Promise.resolve();
    });

    const handle2 = await client2
      .resolveAdapter("direct", undefined)
      .acquire({ id: "worker-restart", projectDirs: [root], sessionDir });

    let sawChunk2!: () => void;
    const chunkReady2 = new Promise<void>((resolve) => {
      sawChunk2 = resolve;
    });

    const exec2 = handle2.sandbox.execFile(
      process.execPath,
      ["-e", "process.stdout.write('ALIVE'); setTimeout(() => {}, 10000);"],
      {
        cwd: root,
        onData: () => {
          sawChunk2();
        },
      }
    );

    await chunkReady2;
    conn2.dropSocket();

    const conn3 = await wsServer.connectPair();
    // Attach to a DIFFERENT runtime that has no memory of exec2.
    runtime2.attach(conn3.workerTransport);
    client2.attachTransport(conn3.brainTransport);

    await expect(exec2).rejects.toBeInstanceOf(SandboxExecDisconnectedError);
  });

  test("terminates orphaned execs and evicts completed buffers after safety TTLs", async () => {
    const root = makeTempDir("aify-orphan-ttl-");
    const sessionDir = makeTempDir("aify-orphan-ttl-sess-");
    const runtime = createWorkerRuntime({
      orphanExecTtlMs: 120,
      completedExecTtlMs: 300,
    });
    cleanups.push(async () => {
      await runtime.shutdown();
    });

    const [brainT1, workerT1] = createInProcessTransportPair();
    let capturedExecId = "";
    const wrappedBrainT1: WorkerTransport = {
      send(frame) {
        try {
          const decoded = decodeWorkerFrame(frame);
          if (
            decoded.type === FRAME_RPC_REQ &&
            decoded.header.method === "exec.start"
          ) {
            const params = decoded.header.params as { execId?: string };
            if (typeof params.execId === "string") {
              capturedExecId = params.execId;
            }
          }
        } catch {
          // Ignore non-RPC frames.
        }
        brainT1.send(frame);
      },
      onFrame: (listener) => brainT1.onFrame(listener),
      onClose: (listener) => brainT1.onClose(listener),
      close: (code, reason) => brainT1.close(code, reason),
    };
    runtime.attach(workerT1);
    const client1 = createWorkerClient(wrappedBrainT1, {
      disconnectGraceMs: 10_000,
    });
    cleanups.push(() => {
      client1.close();
      return Promise.resolve();
    });

    const handle = await client1
      .resolveAdapter("direct", undefined)
      .acquire({ id: "orphan-test", projectDirs: [root], sessionDir });

    let childPid: number | undefined;
    let pidReady!: () => void;
    const waitPid = new Promise<void>((resolve) => {
      pidReady = resolve;
    });

    const execPromise = handle.sandbox.execFile(
      process.execPath,
      ["-e", "console.log(process.pid); setTimeout(() => {}, 30000);"],
      {
        cwd: root,
        onData: (_ch, chunk) => {
          const parsed = Number.parseInt(chunk.toString("utf-8").trim(), 10);
          if (Number.isFinite(parsed) && parsed > 0 && childPid === undefined) {
            childPid = parsed;
            pidReady();
          }
        },
      }
    );
    // Avoid unhandled rejection when client1 closes during cleanup.
    execPromise.catch(() => undefined);

    await waitPid;
    expect(childPid).toBeDefined();

    // Disconnect without ever resuming: orphanExecTtlMs must terminate the process tree.
    workerT1.close(1006, "brain vanished");

    await expect(waitForGone(childPid!, 3000)).resolves.toBeTruthy();
    await expect(runtime.waitForIdle(2000)).resolves.toBeTruthy();

    // After orphan termination, the completed exec must be visible first and then
    // evicted after completedExecTtlMs (proving real TTL eviction on the actual execId).
    expect(capturedExecId.length).toBeGreaterThan(0);
    const [brainT2, workerT2] = createInProcessTransportPair();
    runtime.attach(workerT2);
    const client2 = createWorkerClient(brainT2);
    cleanups.push(() => {
      client2.close();
      return Promise.resolve();
    });

    const beforeEvict = await client2.execStatus(capturedExecId);
    await new Promise((resolve) => {
      setTimeout(resolve, 380);
    });
    const afterEvict = await client2.execStatus(capturedExecId);

    expect({
      beforeFound: beforeEvict.found,
      beforeState: beforeEvict.state,
      afterFound: afterEvict.found,
      afterState: afterEvict.state,
    }).toStrictEqual({
      beforeFound: true,
      beforeState: "exited",
      afterFound: false,
      afterState: "not_found",
    });
  });

  test("preserves pendingKills across disconnect grace and terminates child process tree on reconnect", async () => {
    const root = makeTempDir("aify-worker-pending-kill-");
    const sessionDir = makeTempDir("aify-worker-pending-kill-sess-");

    const runtime = createWorkerRuntime({ orphanExecTtlMs: 30_000 });
    cleanups.push(() => runtime.shutdown());

    const [brainT1, workerT1] = createInProcessTransportPair();
    runtime.attach(workerT1);
    const client = createWorkerClient(brainT1, { disconnectGraceMs: 10_000 });
    cleanups.push(() => {
      client.close();
      return Promise.resolve();
    });

    const handle = await client
      .resolveAdapter("direct", undefined)
      .acquire({ id: "pending-kill-test", projectDirs: [root], sessionDir });

    const ac = new AbortController();
    let childPid: number | undefined;
    let pidReady!: () => void;
    const waitPid = new Promise<void>((resolve) => {
      pidReady = resolve;
    });

    const execPromise = handle.sandbox.execFile(
      process.execPath,
      ["-e", "console.log(process.pid); setTimeout(() => {}, 30000);"],
      {
        cwd: root,
        signal: ac.signal,
        onData: (_ch, chunk) => {
          const parsed = Number.parseInt(chunk.toString("utf-8").trim(), 10);
          if (Number.isFinite(parsed) && parsed > 0 && childPid === undefined) {
            childPid = parsed;
            pidReady();
          }
        },
      }
    );

    await waitPid;
    expect(childPid).toBeDefined();

    // Disconnect while command is running, then trigger Stop (abort) while offline.
    workerT1.close(1006, "offline before stop");
    ac.abort();

    const settled = await execPromise;
    expect(settled.aborted).toBeTruthy();
    // Client must still report waiting work so ComputerHub reuses it to flush pendingKills.
    expect(client.hasWaitingExecs()).toBeTruthy();

    // Reconnect: client flushes exec.kill and the remote process exits immediately.
    const [brainT2, workerT2] = createInProcessTransportPair();
    runtime.attach(workerT2);
    client.attachTransport(brainT2);

    await expect(waitForGone(childPid!, 3000)).resolves.toBeTruthy();
    await expect(runtime.waitForIdle(2000)).resolves.toBeTruthy();
  });

  test("reattaching a half-open transport transitions active execs and resumes via exec.resume", async () => {
    const root = makeTempDir("aify-worker-halfopen-");
    const sessionDir = makeTempDir("aify-worker-halfopen-sess-");

    const runtime = createWorkerRuntime();
    cleanups.push(() => runtime.shutdown());

    const [brainT1, workerT1] = createInProcessTransportPair();
    runtime.attach(workerT1);
    const client = createWorkerClient(brainT1, { disconnectGraceMs: 10_000 });
    cleanups.push(() => {
      client.close();
      return Promise.resolve();
    });

    const handle = await client
      .resolveAdapter("direct", undefined)
      .acquire({ id: "halfopen-test", projectDirs: [root], sessionDir });

    let stdout = "";
    let sawFirst!: () => void;
    const waitFirst = new Promise<void>((resolve) => {
      sawFirst = resolve;
    });

    const execPromise = handle.sandbox.execFile(
      process.execPath,
      [
        "-e",
        "process.stdout.write('HALF1\\n'); setTimeout(() => { process.stdout.write('HALF2\\n'); process.exit(0); }, 250);",
      ],
      {
        cwd: root,
        onData: (ch, chunk) => {
          if (ch === "stdout") {
            stdout += chunk.toString("utf-8");
            if (stdout.includes("HALF1")) {
              sawFirst();
            }
          }
        },
      }
    );

    await waitFirst;

    // Simulate half-open reconnect: attach T2 WITHOUT closing brainT1 first.
    const [brainT2, workerT2] = createInProcessTransportPair();
    runtime.attach(workerT2);
    client.attachTransport(brainT2);

    const result = await execPromise;
    expect({ exitCode: result.exitCode, stdout }).toStrictEqual({
      exitCode: 0,
      stdout: "HALF1\nHALF2\n",
    });
  });

  test("handles synchronous transport.send errors without crashing or hanging waitForIdle", async () => {
    const root = makeTempDir("aify-worker-send-err-");
    const sessionDir = makeTempDir("aify-worker-send-err-sess-");

    const runtime = createWorkerRuntime();
    cleanups.push(() => runtime.shutdown());

    const [brainT, rawWorkerT] = createInProcessTransportPair();
    let failStreamSends = false;
    const flakyWorkerT: WorkerTransport = {
      send(frame) {
        if (failStreamSends) {
          throw new Error("simulated broken pipe on send");
        }
        rawWorkerT.send(frame);
      },
      onFrame: (listener) => rawWorkerT.onFrame(listener),
      onClose: (listener) => rawWorkerT.onClose(listener),
      close: (code, reason) => rawWorkerT.close(code, reason),
    };
    runtime.attach(flakyWorkerT);
    const client = createWorkerClient(brainT, { disconnectGraceMs: 5000 });
    cleanups.push(() => {
      client.close();
      return Promise.resolve();
    });

    const handle = await client
      .resolveAdapter("direct", undefined)
      .acquire({ id: "send-err-test", projectDirs: [root], sessionDir });

    let sawFirst!: () => void;
    const waitFirst = new Promise<void>((resolve) => {
      sawFirst = resolve;
    });

    const execPromise = handle.sandbox.execFile(
      process.execPath,
      [
        "-e",
        "process.stdout.write('OK1\\n'); setTimeout(() => { process.stdout.write('OK2\\n'); process.exit(0); }, 100);",
      ],
      {
        cwd: root,
        onData: (_ch, chunk) => {
          if (chunk.toString("utf-8").includes("OK1")) {
            failStreamSends = true;
            sawFirst();
          }
        },
      }
    );
    execPromise.catch(() => undefined);

    await waitFirst;
    await expect(runtime.waitForIdle(3000)).resolves.toBeTruthy();
  });

  test("rejects new exec.start calls with WORKER_DRAINING while draining for an update", async () => {
    const root = makeTempDir("aify-worker-draining-");
    const sessionDir = makeTempDir("aify-worker-draining-sess-");

    const runtime = createWorkerRuntime();
    cleanups.push(() => runtime.shutdown());

    const [brainT, workerT] = createInProcessTransportPair();
    runtime.attach(workerT);
    const client = createWorkerClient(brainT, { disconnectGraceMs: 5000 });
    cleanups.push(() => {
      client.close();
      return Promise.resolve();
    });

    const handle = await client
      .resolveAdapter("direct", undefined)
      .acquire({ id: "draining-test", projectDirs: [root], sessionDir });

    let stdout = "";
    let sawFirst!: () => void;
    const waitFirst = new Promise<void>((resolve) => {
      sawFirst = resolve;
    });

    const inFlight = handle.sandbox.execFile(
      process.execPath,
      [
        "-e",
        "process.stdout.write('IN_FLIGHT\\n'); setTimeout(() => { process.stdout.write('DONE\\n'); process.exit(0); }, 180);",
      ],
      {
        cwd: root,
        onData: (ch, chunk) => {
          if (ch === "stdout") {
            stdout += chunk.toString("utf-8");
            if (stdout.includes("IN_FLIGHT")) {
              sawFirst();
            }
          }
        },
      }
    );

    await waitFirst;
    runtime.beginDrain();

    await expect(
      handle.sandbox.execFile(process.execPath, ["-e", "process.exit(0);"], {
        cwd: root,
      })
    ).rejects.toMatchObject({ code: "WORKER_DRAINING" });

    const finished = await inFlight;
    expect({ exitCode: finished.exitCode, stdout }).toStrictEqual({
      exitCode: 0,
      stdout: "IN_FLIGHT\nDONE\n",
    });
  });

  test("negotiates major protocol version and preserves WorkerProtocolVersionError on mismatched wire frames", async () => {
    const compat = negotiateWorkerHandshake({
      protocolVersion: WORKER_PROTOCOL_VERSION,
      os: "darwin",
      arch: "arm64",
      hostname: "dev-mac",
      shells: ["bash"],
      supportedIsolationTiers: ["direct"],
      capabilities: ["fs", "exec", "exec-resume"],
      workerVersion: "0.2.5",
    });
    const incompat = negotiateWorkerHandshake({
      protocolVersion: WORKER_PROTOCOL_VERSION + 1,
      os: "linux",
      arch: "x64",
      hostname: "future-box",
      shells: ["bash"],
      supportedIsolationTiers: ["direct"],
      capabilities: ["fs"],
      workerVersion: "2.0.0",
    });

    expect(compat.compatible).toBeTruthy();
    expect(incompat.compatible).toBeFalsy();

    // Wire byte 0 version mismatch throws typed WorkerProtocolVersionError during handshake.
    const [brainT, workerT] = createInProcessTransportPair();
    workerT.onFrame(() => {
      const response = encodeWorkerFrame(FRAME_RPC_RES, {
        id: 0,
        ok: true,
        result: {},
      });
      response[0] = WORKER_PROTOCOL_VERSION + 2;
      workerT.send(response);
    });

    await expect(handshakeWorkerTransport(brainT, 2000)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof WorkerProtocolVersionError &&
        error.receivedVersion === WORKER_PROTOCOL_VERSION + 2 &&
        error.expectedVersion === WORKER_PROTOCOL_VERSION
    );
  });
});
