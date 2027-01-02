import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { serve } from "@hono/node-server";
import type { ServerType } from "@hono/node-server";
import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { startFakeProvider } from "@workspace/agent/testing";
import type { FakeProvider } from "@workspace/agent/testing";
import {
  computeFileSha256,
  connectWorker,
  createInProcessTransportPair,
  createWorkerRuntime,
  encodeWorkerFrame,
  FRAME_RPC_RES,
  pairWorker,
  startWorkerWatchdog,
  WORKER_PROTOCOL_VERSION,
} from "@workspace/worker";
import type { ConnectedWorkerHandle, WatchdogHandle } from "@workspace/worker";
import { afterAll, afterEach, describe, expect, test } from "vitest";

import { createApp } from "../src/app";
import { createComputerHub } from "../src/computer/hub";
import type { ComputerRepository } from "../src/routers/computer/computer.repository";
import { attachWebSocket } from "../src/ws";
import { createTestServer } from "./helpers";
import type { CreateTestServerOptions, TestServer } from "./helpers";

const DIST_BUNDLE = path.resolve(
  import.meta.dirname,
  "../../worker/dist/worker.mjs"
);
const PROVIDER_ID = "resilience-provider";
const MODEL_ID = "resilience-model";
const MODEL_REF = { providerId: PROVIDER_ID, modelId: MODEL_ID };

interface LiveBrain {
  readonly testServer: TestServer;
  readonly origin: string;
  readonly httpServer: Server;
  dropUpgradedSockets(): void;
  close(): Promise<void>;
}

function sha256Of(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

async function waitFor<T>(
  read: () => Promise<T | undefined> | T | undefined,
  label: string,
  timeoutMs = 15_000
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined) {
      return value;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 40);
    });
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function userTurn(id: string, text: string) {
  const now = Date.now();
  return {
    id,
    type: "user" as const,
    createdAt: now,
    status: "done" as const,
    content: [
      {
        id: `${id}-step`,
        type: "user" as const,
        createdAt: now,
        status: "done" as const,
        content: [{ type: "text" as const, text, createdAt: now }],
      },
    ],
  };
}

describe("Brain + Worker resilience: exec.resume, grace pause, version_mismatch, and watchdog self-update (AIFY0-336)", () => {
  const brains: LiveBrain[] = [];
  const workers: ConnectedWorkerHandle[] = [];
  const watchdogs: WatchdogHandle[] = [];
  const providers: FakeProvider[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(watchdogs.splice(0).map((w) => w.stop()));
    await Promise.all(workers.splice(0).map((w) => w.stop()));
    await Promise.all(brains.splice(0).map((b) => b.close()));
    await Promise.all(providers.splice(0).map((p) => p.close()));
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  afterAll(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const makeTempDir = (prefix: string): string => {
    const dir = mkdtempSync(path.join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };

  const startLiveBrain = async (
    options: CreateTestServerOptions & {
      readonly providerBaseURL?: string;
    } = {}
  ): Promise<LiveBrain> => {
    const testServer = await createTestServer("worker-resilience-", options);
    const app = createApp({
      runtime: testServer.runtime,
      webRoot: null,
      ...(options.workerBundlePath === undefined
        ? {}
        : { workerBundlePath: options.workerBundlePath }),
    });
    const httpServer = await new Promise<ServerType>((resolve, reject) => {
      const created = serve(
        { fetch: app.fetch, hostname: "127.0.0.1", port: 0 },
        () => resolve(created)
      );
      created.once("error", reject);
    });
    const closeWs = attachWebSocket(httpServer as unknown as Server, {
      runtime: testServer.runtime,
    });
    const address = httpServer.address();
    if (address === null || typeof address === "string") {
      throw new Error("Expected TCP address");
    }
    const origin = `http://127.0.0.1:${String(address.port)}`;

    if (options.providerBaseURL !== undefined) {
      await testServer.client.setting.update({
        providers: [
          {
            id: PROVIDER_ID,
            name: "Resilience Provider",
            protocol: "chat-completions",
            baseURL: options.providerBaseURL,
            apiKey: "test-key",
            active: true,
            models: [{ id: MODEL_ID, name: "Resilience Model", active: true }],
          },
        ],
        defaultModel: MODEL_REF,
      });
    }

    const rawServer = httpServer as unknown as Server;
    const upgradedSockets = new Set<{ destroy(): void }>();
    rawServer.on("upgrade", (_req, socket) => {
      upgradedSockets.add(socket);
      socket.once("close", () => {
        upgradedSockets.delete(socket);
      });
    });

    const brain: LiveBrain = {
      testServer,
      origin,
      httpServer: rawServer,
      dropUpgradedSockets() {
        const snapshot = [...upgradedSockets];
        for (const socket of snapshot) {
          socket.destroy();
        }
      },
      async close() {
        await closeWs();
        rawServer.closeIdleConnections();
        rawServer.closeAllConnections();
        await new Promise<void>((resolve) => {
          rawServer.close(() => {
            resolve();
          });
        });
        await testServer.close();
      },
    };
    brains.push(brain);
    return brain;
  };

  test("resumes an in-flight command over ComputerHub Reverse WS after mid-command socket drop with zero lost bytes", async () => {
    const brain = await startLiveBrain({ workerDisconnectGraceMs: 10_000 });
    const { client, runtime } = brain.testServer;
    const workDir = makeTempDir("aify-hub-resume-");
    const sessionDir = makeTempDir("aify-hub-resume-sess-");

    const minted = await client.computer.createPairingCode({
      name: "Flaky WiFi Mac",
    });
    const paired = await pairWorker({
      brainUrl: brain.origin,
      pairingCode: minted.code,
      configDir: null,
    });

    let connectCount = 0;
    const worker = connectWorker({
      brainUrl: brain.origin,
      token: paired.token,
      initialRetryMs: 50,
      maxRetryMs: 100,
      onConnected: () => {
        connectCount += 1;
      },
    });
    workers.push(worker);

    await waitFor(
      () =>
        runtime.computerHub.hasConnection(paired.computerId) ? true : undefined,
      "initial worker connect"
    );

    const sandbox = await runtime.sandboxes.acquire({
      sessionId: "sess-hub-resume",
      computerId: paired.computerId,
      projectDirs: [workDir],
      sessionDir,
    });

    let stdout = "";
    let stderr = "";
    let sawPart1!: () => void;
    const part1Ready = new Promise<void>((resolve) => {
      sawPart1 = resolve;
    });

    const script = [
      "process.stdout.write('HUB_PART1\\n');",
      "process.stderr.write('HUB_ERR1\\n');",
      "setTimeout(() => {",
      "  process.stdout.write('HUB_PART2_OFFLINE\\n');",
      "  process.stderr.write('HUB_ERR2_OFFLINE\\n');",
      "}, 120);",
      "setTimeout(() => {",
      "  process.stdout.write('HUB_PART3_RESUMED\\n');",
      "  process.exit(0);",
      "}, 400);",
    ].join(" ");

    const execPromise = sandbox.execFile(process.execPath, ["-e", script], {
      cwd: workDir,
      onData: (channel, chunk) => {
        const text = chunk.toString("utf-8");
        if (channel === "stdout") {
          stdout += text;
        } else {
          stderr += text;
        }
        if (stdout.includes("HUB_PART1") && stderr.includes("HUB_ERR1")) {
          sawPart1();
        }
      },
    });

    await part1Ready;

    // Abruptly destroy the upgraded TCP socket on the Brain server to simulate
    // a real transient Wi-Fi drop without invoking permanent Computer revocation.
    brain.dropUpgradedSockets();

    await waitFor(
      () => (connectCount >= 2 ? true : undefined),
      "worker reconnected"
    );

    const result = await execPromise;
    expect({
      exitCode: result.exitCode,
      aborted: result.aborted,
      timedOut: result.timedOut,
      stdout,
      stderr,
      connectCount: connectCount >= 2,
    }).toStrictEqual({
      exitCode: 0,
      aborted: false,
      timedOut: false,
      stdout: "HUB_PART1\nHUB_PART2_OFFLINE\nHUB_PART3_RESUMED\n",
      stderr: "HUB_ERR1\nHUB_ERR2_OFFLINE\n",
      connectCount: true,
    });
  });

  test("settles command as disconnected and pauses the Run when disconnect exceeds grace window without losing prior Transcript", async () => {
    const workDir = makeTempDir("aify-grace-run-");
    const longCmd = `${JSON.stringify(process.execPath)} -e "process.stdout.write('PARTIAL_BEFORE_DROP\\n'); setTimeout(() => {}, 30000);"`;

    const fakeProvider = await startFakeProvider({
      scenario: {
        name: "worker-grace-pause",
        rules: [
          {
            when: { stream: false },
            answer: "Grace Pause Session",
          },
          {
            when: { stream: true, bodyContains: "Turn 1 hello" },
            answer: "Turn 1 transcript preserved.",
          },
          {
            when: { stream: true, bodyContains: "Run remote build" },
            toolCall: {
              id: "call-remote-long",
              name: "bash",
              args: {
                command: longCmd,
                description: "Run long remote build",
              },
            },
          },
          {
            when: { stream: true },
            answer: "Should never reach post-disconnect model step.",
          },
        ],
      },
    });
    providers.push(fakeProvider);

    const brain = await startLiveBrain({
      providerBaseURL: fakeProvider.baseURL,
      workerDisconnectGraceMs: 250,
    });
    const { client, runtime } = brain.testServer;

    const minted = await client.computer.createPairingCode({
      name: "Grace Pause Box",
    });
    const paired = await pairWorker({
      brainUrl: brain.origin,
      pairingCode: minted.code,
      configDir: null,
    });

    const worker = connectWorker({
      brainUrl: brain.origin,
      token: paired.token,
      initialRetryMs: 50,
    });
    workers.push(worker);

    await waitFor(
      () =>
        runtime.computerHub.hasConnection(paired.computerId) ? true : undefined,
      "worker online"
    );

    const project = await client.project.create({
      name: "Remote Grace Project",
      computerId: paired.computerId,
      primaryDir: workDir,
      additionalDirs: [],
    });

    const sessionId = "sess-grace-pause";
    // Turn 1 settles cleanly and is persisted in Transcript.
    await client.session.createSession({
      sessionId,
      botId: DEFAULT_BOT_ID,
      projectId: project!.id,
      model: MODEL_REF,
      approvalPolicy: "unrestricted",
      turns: [userTurn("u-1", "Turn 1 hello")],
    });

    await waitFor(async () => {
      const row = await runtime.store.getSessionById(sessionId);
      return row?.status === "idle" ? row : undefined;
    }, "turn 1 settled");

    // Turn 2 invokes the long-running bash command on the remote Worker.
    await client.session.createSession({
      sessionId,
      model: MODEL_REF,
      turns: [userTurn("u-2", "Run remote build")],
    });

    // Wait until the remote command is actively running on the Worker.
    await waitFor(
      () => (worker.runtime.activeExecCount > 0 ? true : undefined),
      "remote exec started"
    );

    // Give stdout a brief moment to emit PARTIAL_BEFORE_DROP before severing.
    await new Promise((resolve) => {
      setTimeout(resolve, 120);
    });

    // Stop the Worker permanently without reconnecting so grace expires.
    await worker.stop();

    // Session must settle as `interrupted` and Runner must pause the session.
    const settledSession = await waitFor(async () => {
      const row = await runtime.store.getSessionById(sessionId);
      return row?.status === "interrupted" ? row : undefined;
    }, "session interrupted after grace timeout");

    const runnerSnapshot = runtime.agentRunner.state();
    const pausedEntry = runnerSnapshot.paused.find(
      (entry) => entry.sessionId === sessionId
    );

    const persistedTurns = await client.session.listSessionTurns({ sessionId });
    const assistantTurns = persistedTurns.filter(
      (turn): turn is Extract<typeof turn, { type: "assistant" }> =>
        turn.type === "assistant"
    );
    let turn1Text = "";
    for (const step of assistantTurns[0]?.content ?? []) {
      if (step.type === "assistant") {
        for (const part of step.content) {
          if (part.type === "text") {
            turn1Text += part.text;
          }
        }
      }
    }
    const turn2 = assistantTurns.at(-1);
    const turn2Json = JSON.stringify(turn2);

    expect({
      sessionStatus: settledSession.status,
      pausedReason: pausedEntry?.reason,
      turn1Status: assistantTurns[0]?.status,
      turn1Text,
      turn2Status: turn2?.status,
      turn2InterruptReason:
        turn2?.status === "interrupted" ? turn2.interruptReason : undefined,
      preservedPartialOutput: turn2Json.includes("PARTIAL_BEFORE_DROP"),
      noPostDisconnectStep: !turn2Json.includes(
        "Should never reach post-disconnect model step."
      ),
    }).toStrictEqual({
      sessionStatus: "interrupted",
      pausedReason: "interrupted",
      turn1Status: "done",
      turn1Text: "Turn 1 transcript preserved.",
      turn2Status: "interrupted",
      turn2InterruptReason: "worker_disconnected",
      preservedPartialOutput: true,
      noPostDisconnectStep: true,
    });
  });

  test("exposes both protocol versions on version_mismatch (including wire version byte mismatch) and refuses runs", async () => {
    const brain = await startLiveBrain();
    const { client, runtime } = brain.testServer;

    const minted = await client.computer.createPairingCode({
      name: "Future Wire Box",
    });
    const paired = await pairWorker({
      brainUrl: brain.origin,
      pairingCode: minted.code,
      configDir: null,
    });

    // Simulate a Worker speaking wire protocol byte v(N+2).
    const [brainT, workerT] = createInProcessTransportPair();
    workerT.onFrame(() => {
      const frame = encodeWorkerFrame(FRAME_RPC_RES, {
        id: 0,
        ok: true,
        result: {},
      });
      frame[0] = WORKER_PROTOCOL_VERSION + 2;
      workerT.send(frame);
    });

    const accepted = await runtime.computerHub.acceptWorkerConnection(
      paired.computerId,
      brainT
    );
    expect(accepted.ok).toBeFalsy();

    const { computer } = await client.computer.get({
      computerId: paired.computerId,
    });
    const { computers } = await client.computer.list();
    const listed = computers.find((c) => c.id === paired.computerId);

    expect({
      status: computer.status,
      workerProtocol: computer.protocolVersion,
      serverProtocol: computer.serverProtocolVersion,
      listedStatus: listed?.status,
      listedServerProtocol: listed?.serverProtocolVersion,
      canSelfUpdate: computer.canSelfUpdate,
      updateAvailable: computer.updateAvailable,
    }).toStrictEqual({
      status: "version_mismatch",
      workerProtocol: WORKER_PROTOCOL_VERSION + 2,
      serverProtocol: WORKER_PROTOCOL_VERSION,
      listedStatus: "version_mismatch",
      listedServerProtocol: WORKER_PROTOCOL_VERSION,
      canSelfUpdate: false,
      updateAvailable: false,
    });

    await expect(
      client.computer.triggerUpdate({ computerId: paired.computerId })
    ).rejects.toMatchObject({ code: "COMPUTER_UNAVAILABLE" });

    await expect(
      runtime.computerService.resolveComputerForRun(paired.computerId)
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes("incompatible Worker protocol version") &&
        error.message.includes(
          `Worker v${String(WORKER_PROTOCOL_VERSION + 2)} / Brain v${String(WORKER_PROTOCOL_VERSION)}`
        )
    );
  });

  test("resumes in-flight exec via ComputerHub when a replacement socket connects before the half-open old socket closes", async () => {
    const brain = await startLiveBrain({ workerDisconnectGraceMs: 10_000 });
    const { client, runtime } = brain.testServer;
    const workDir = makeTempDir("aify-hub-halfopen-");
    const sessionDir = makeTempDir("aify-hub-halfopen-sess-");

    const minted = await client.computer.createPairingCode({
      name: "Half-Open Mac",
    });
    const paired = await pairWorker({
      brainUrl: brain.origin,
      pairingCode: minted.code,
      configDir: null,
    });

    const workerRuntime = createWorkerRuntime();
    try {
      const [brainT1, workerT1] = createInProcessTransportPair();
      const conn1 = workerRuntime.attach(workerT1);
      const firstAccepted = await runtime.computerHub.acceptWorkerConnection(
        paired.computerId,
        brainT1
      );
      expect(firstAccepted.ok).toBeTruthy();

      const sandbox = await runtime.sandboxes.acquire({
        sessionId: "sess-halfopen-hub",
        computerId: paired.computerId,
        projectDirs: [workDir],
        sessionDir,
      });

      let stdout = "";
      let sawPart1!: () => void;
      const part1Ready = new Promise<void>((resolve) => {
        sawPart1 = resolve;
      });

      const execPromise = sandbox.execFile(
        process.execPath,
        [
          "-e",
          "process.stdout.write('BEFORE_SUPERSEDE\\n'); setTimeout(() => { process.stdout.write('AFTER_SUPERSEDE\\n'); process.exit(0); }, 250);",
        ],
        {
          cwd: workDir,
          onData: (ch, chunk) => {
            if (ch === "stdout") {
              stdout += chunk.toString("utf-8");
              if (stdout.includes("BEFORE_SUPERSEDE")) {
                sawPart1();
              }
            }
          },
        }
      );

      await part1Ready;

      // Worker connects on T2 while Brain's T1 has not observed a close yet.
      const [brainT2, workerT2] = createInProcessTransportPair();
      workerRuntime.attach(workerT2);
      const secondAccepted = await runtime.computerHub.acceptWorkerConnection(
        paired.computerId,
        brainT2
      );
      expect(secondAccepted.ok).toBeTruthy();

      const result = await execPromise;
      expect({ exitCode: result.exitCode, stdout }).toStrictEqual({
        exitCode: 0,
        stdout: "BEFORE_SUPERSEDE\nAFTER_SUPERSEDE\n",
      });
      await conn1.close();
    } finally {
      await workerRuntime.shutdown();
    }
  });

  test("preserves grace-window waiting execs when a reconnecting socket drops during status registration", async () => {
    const workDir = makeTempDir("aify-hub-reg-race-");
    const sessionDir = makeTempDir("aify-hub-reg-race-sess-");

    let pauseNextOnlineWrite = false;
    let onlineWriteStarted!: () => void;
    let releaseOnlineWrite!: () => void;
    const waitOnlineWriteStarted = new Promise<void>((resolve) => {
      onlineWriteStarted = resolve;
    });
    const onlineWriteGate = new Promise<void>((resolve) => {
      releaseOnlineWrite = resolve;
    });

    const repo = {
      async updateRow(_id: string, patch: { status?: string }) {
        if (pauseNextOnlineWrite && patch.status === "online") {
          pauseNextOnlineWrite = false;
          onlineWriteStarted();
          await onlineWriteGate;
        }
      },
    } as unknown as ComputerRepository;

    const hub = createComputerHub({
      computers: repo,
      pingIntervalMs: 0,
      disconnectGraceMs: 10_000,
    });
    const workerRuntime = createWorkerRuntime();

    try {
      const [brainT1, workerT1] = createInProcessTransportPair();
      workerRuntime.attach(workerT1);
      const t1Result = await hub.acceptWorkerConnection(
        "comp-reg-race",
        brainT1
      );
      expect(t1Result.ok).toBeTruthy();

      const remote = hub.getClient("comp-reg-race");
      expect(remote).toBeDefined();
      const handle = await remote!
        .resolveAdapter("direct", undefined)
        .acquire({ id: "reg-race-sess", projectDirs: [workDir], sessionDir });

      let stdout = "";
      let sawPart1!: () => void;
      const waitPart1 = new Promise<void>((resolve) => {
        sawPart1 = resolve;
      });

      const execPromise = handle.sandbox.execFile(
        process.execPath,
        [
          "-e",
          "process.stdout.write('REG1\\n'); setTimeout(() => { process.stdout.write('REG2\\n'); process.exit(0); }, 250);",
        ],
        {
          cwd: workDir,
          onData: (ch, chunk) => {
            if (ch === "stdout") {
              stdout += chunk.toString("utf-8");
              if (stdout.includes("REG1")) {
                sawPart1();
              }
            }
          },
        }
      );

      await waitPart1;

      // Drop T1 so the client enters drainingClients.
      workerT1.close(1006, "first drop");

      // Reconnect on T2, pausing inside `enqueueStatusWrite({ status: "online" })`.
      pauseNextOnlineWrite = true;
      const [brainT2, workerT2] = createInProcessTransportPair();
      workerRuntime.attach(workerT2);
      const acceptT2 = hub.acceptWorkerConnection("comp-reg-race", brainT2);

      await waitOnlineWriteStarted;
      // Drop T2 WHILE registration is still awaiting the DB status write.
      workerT2.close(1006, "drop during registration");
      releaseOnlineWrite();
      const t2Result = await acceptT2;
      expect(t2Result.ok).toBeFalsy();

      // Reconnect on T3: the original client must still be preserved and resume cleanly.
      const [brainT3, workerT3] = createInProcessTransportPair();
      workerRuntime.attach(workerT3);
      const t3Result = await hub.acceptWorkerConnection(
        "comp-reg-race",
        brainT3
      );
      expect(t3Result.ok).toBeTruthy();

      const result = await execPromise;
      expect({ exitCode: result.exitCode, stdout }).toStrictEqual({
        exitCode: 0,
        stdout: "REG1\nREG2\n",
      });
    } finally {
      hub.closeAll();
      await workerRuntime.shutdown();
    }
  });

  test("triggers standalone watchdog self-update via computer.triggerUpdate, drains active exec, verifies SHA-256, and restarts", async () => {
    const dir = makeTempDir("aify-e2e-watchdog-");
    const workDir = makeTempDir("aify-e2e-watchdog-work-");
    const sessionDir = makeTempDir("aify-e2e-watchdog-sess-");

    const baseBundle = readFileSync(DIST_BUNDLE);
    const v1Bytes = Buffer.concat([baseBundle, Buffer.from("\n// brain-v1\n")]);
    const v2Bytes = Buffer.concat([baseBundle, Buffer.from("\n// brain-v2\n")]);
    const v1Sha = sha256Of(v1Bytes);
    const v2Sha = sha256Of(v2Bytes);

    const brainBundlePath = path.join(dir, "brain-worker.mjs");
    const workerBundlePath = path.join(dir, "installed-worker.mjs");
    writeFileSync(brainBundlePath, v1Bytes, { mode: 0o755 });
    writeFileSync(workerBundlePath, v1Bytes, { mode: 0o755 });

    const brain = await startLiveBrain({ workerBundlePath: brainBundlePath });
    const { client, runtime } = brain.testServer;

    const minted = await client.computer.createPairingCode({
      name: "Watchdog Box",
    });
    const paired = await pairWorker({
      brainUrl: brain.origin,
      pairingCode: minted.code,
      configDir: null,
    });

    const watchdog = startWorkerWatchdog({
      brainUrl: brain.origin,
      bundlePath: workerBundlePath,
      childArgs: [
        "worker",
        "start",
        "--brain-url",
        brain.origin,
        "--token",
        paired.token,
      ],
      pollIntervalMs: 0,
      onLog: () => undefined,
    });
    watchdogs.push(watchdog);

    const onlineV1 = await waitFor(async () => {
      const { computer } = await client.computer.get({
        computerId: paired.computerId,
      });
      return computer.status === "online" && computer.bundleSha256 === v1Sha
        ? computer
        : undefined;
    }, "watchdog v1 online");

    const upToDate = await client.computer.triggerUpdate({
      computerId: paired.computerId,
    });

    // Upgrade Brain's served bundle to v2.
    writeFileSync(brainBundlePath, v2Bytes, { mode: 0o755 });

    const beforeTrigger = await client.computer.get({
      computerId: paired.computerId,
    });

    expect({
      canSelfUpdate: onlineV1.canSelfUpdate,
      updateAvailableBeforeUpgrade: onlineV1.updateAvailable,
      serverProtocolVersion: onlineV1.serverProtocolVersion,
      upToDateStatus: upToDate.status,
      updateAvailableAfterUpgrade: beforeTrigger.computer.updateAvailable,
    }).toStrictEqual({
      canSelfUpdate: true,
      updateAvailableBeforeUpgrade: false,
      serverProtocolVersion: WORKER_PROTOCOL_VERSION,
      upToDateStatus: "up_to_date",
      updateAvailableAfterUpgrade: true,
    });

    // Start an in-flight command on v1 so watchdog must drain before restarting.
    const sandbox = await runtime.sandboxes.acquire({
      sessionId: "sess-watchdog-drain",
      computerId: paired.computerId,
      projectDirs: [workDir],
      sessionDir,
    });

    let stdout = "";
    let sawStart!: () => void;
    const waitStart = new Promise<void>((resolve) => {
      sawStart = resolve;
    });

    const execPromise = sandbox.execFile(
      process.execPath,
      [
        "-e",
        "process.stdout.write('DRAIN_BEGIN\\n'); setTimeout(() => { process.stdout.write('DRAIN_COMPLETE\\n'); process.exit(0); }, 350);",
      ],
      {
        cwd: workDir,
        onData: (channel, chunk) => {
          if (channel === "stdout") {
            stdout += chunk.toString("utf-8");
            if (stdout.includes("DRAIN_BEGIN")) {
              sawStart();
            }
          }
        },
      }
    );

    await waitStart;

    // Trigger manual "Update now" via the same oRPC endpoint the Computers UI calls.
    const triggered = await client.computer.triggerUpdate({
      computerId: paired.computerId,
    });
    expect(triggered).toStrictEqual({
      computerId: paired.computerId,
      status: "updating",
      activeExecCount: 1,
      targetSha256: v2Sha,
    });

    // In-flight command completes untouched with zero interruption.
    const execResult = await execPromise;
    expect({
      exitCode: execResult.exitCode,
      stdout,
    }).toStrictEqual({
      exitCode: 0,
      stdout: "DRAIN_BEGIN\nDRAIN_COMPLETE\n",
    });

    // Watchdog swaps to v2 and reconnects cleanly.
    const onlineV2 = await waitFor(async () => {
      const { computer } = await client.computer.get({
        computerId: paired.computerId,
      });
      return computer.status === "online" && computer.bundleSha256 === v2Sha
        ? computer
        : undefined;
    }, "watchdog v2 reconnected");

    const diskSha = await computeFileSha256(workerBundlePath);
    expect({
      diskSha,
      bundleSha256: onlineV2.bundleSha256,
      updateAvailable: onlineV2.updateAvailable,
      canSelfUpdate: onlineV2.canSelfUpdate,
    }).toStrictEqual({
      diskSha: v2Sha,
      bundleSha256: v2Sha,
      updateAvailable: false,
      canSelfUpdate: true,
    });
  });
});
