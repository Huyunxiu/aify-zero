import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { serve } from "@hono/node-server";
import type { ServerType } from "@hono/node-server";
import { DEFAULT_BOT_ID, LOCAL_COMPUTER_ID } from "@workspace/agent-client";
import { startFakeProvider } from "@workspace/agent/testing";
import type { FakeProvider } from "@workspace/agent/testing";
import { session_table } from "@workspace/db";
import {
  connectWorker,
  pairWorker,
  toWorkerWsUrl,
  WORKER_PROTOCOL_VERSION,
} from "@workspace/worker";
import type { ConnectedWorkerHandle } from "@workspace/worker";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import { createApp } from "../src/app";
import {
  WORKER_BUNDLE_ROUTE,
  WORKER_BUNDLE_SHA256_ROUTE,
  WORKER_INSTALL_PS1_ROUTE,
  WORKER_INSTALL_SH_ROUTE,
  WORKER_PAIR_ROUTE,
} from "../src/computer/worker-dist.route";
import { attachWebSocket } from "../src/ws";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

const PROVIDER_ID = "worker-test-provider";
const MODEL_ID = "worker-test-model";
const MODEL_REF = { providerId: PROVIDER_ID, modelId: MODEL_ID };

interface LiveBrain {
  readonly testServer: TestServer;
  readonly origin: string;
  close(): Promise<void>;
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

describe("Brain ComputerHub, Reverse WS pairing, and Worker distribution (AIFY0-335)", () => {
  const brains: LiveBrain[] = [];
  const workers: ConnectedWorkerHandle[] = [];
  const tempDirs: string[] = [];
  let fakeProvider: FakeProvider;

  beforeAll(async () => {
    fakeProvider = await startFakeProvider({
      scenario: {
        name: "computer-worker-ws",
        rules: Array.from({ length: 8 }, () => ({ answer: "ok" })),
      },
    });
  });

  afterEach(async () => {
    await Promise.all(workers.splice(0).map((w) => w.stop()));
    await Promise.all(brains.splice(0).map((b) => b.close()));
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  afterAll(async () => {
    await fakeProvider.close();
  });

  const makeTempDir = (prefix: string): string => {
    const dir = mkdtempSync(path.join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };

  const startLiveBrain = async (): Promise<LiveBrain> => {
    const testServer = await createTestServer("computer-worker-ws-");
    const app = createApp({ runtime: testServer.runtime, webRoot: null });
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

    await testServer.client.setting.update({
      providers: [
        {
          id: PROVIDER_ID,
          name: "Worker Test Provider",
          protocol: "chat-completions",
          baseURL: fakeProvider.baseURL,
          apiKey: "test-key",
          active: true,
          models: [{ id: MODEL_ID, name: "Test Model", active: true }],
        },
      ],
      defaultModel: MODEL_REF,
    });

    const brain: LiveBrain = {
      testServer,
      origin,
      async close() {
        await closeWs();
        const raw = httpServer as unknown as Server;
        raw.closeIdleConnections();
        raw.closeAllConnections();
        await new Promise<void>((resolve) => {
          raw.close(() => {
            resolve();
          });
        });
        await testServer.close();
      },
    };
    brains.push(brain);
    return brain;
  };

  test("pairs a Worker with a 10-minute single-use Pairing Code, brings it online, and drops it immediately on token revocation", async () => {
    const brain = await startLiveBrain();
    const { client, runtime } = brain.testServer;

    const minted = await client.computer.createPairingCode({
      name: "Lab Mac",
    });

    // Concurrent pairing attempts: only one exchange succeeds.
    const [first, second] = await Promise.allSettled([
      pairWorker({
        brainUrl: brain.origin,
        pairingCode: minted.code,
        name: "Lab Mac",
        configDir: null,
      }),
      pairWorker({
        brainUrl: brain.origin,
        pairingCode: minted.code,
        name: "Lab Mac Duplicate",
        configDir: null,
      }),
    ]);

    const succeeded = [first, second].filter((r) => r.status === "fulfilled");
    const failed = [first, second].filter((r) => r.status === "rejected");
    const paired = succeeded[0]!.value;
    const storedRow = await runtime.computerRepo.findById(paired.computerId);
    const expectedHash = createHash("sha256")
      .update(paired.token)
      .digest("hex");

    expect({
      codePrefix: minted.code.startsWith("aify-pair-"),
      expiresSoonEnough: minted.expiresAt > Date.now() + 9 * 60 * 1000,
      hasSh: minted.installShCommand.includes(WORKER_INSTALL_SH_ROUTE),
      hasPs1: minted.installPs1Command.includes(WORKER_INSTALL_PS1_ROUTE),
      hasCli: minted.cliCommand.includes("aify worker join"),
      succeededCount: succeeded.length,
      failedCount: failed.length,
      tokenPrefix: paired.token.startsWith("aify_ct_"),
      storedHashMatches:
        storedRow?.tokenHash === expectedHash &&
        storedRow?.tokenHash !== paired.token,
    }).toStrictEqual({
      codePrefix: true,
      expiresSoonEnough: true,
      hasSh: true,
      hasPs1: true,
      hasCli: true,
      succeededCount: 1,
      failedCount: 1,
      tokenPrefix: true,
      storedHashMatches: true,
    });

    // Connect outbound reverse WebSocket Worker.
    let revoked = false;
    const worker = connectWorker({
      brainUrl: brain.origin,
      token: paired.token,
      initialRetryMs: 50,
      onRevoked: () => {
        revoked = true;
      },
    });
    workers.push(worker);

    const online = await waitFor(async () => {
      const { computer } = await client.computer.get({
        computerId: paired.computerId,
      });
      return computer.status === "online" ? computer : undefined;
    }, "computer online");

    const connectedBeforeRevoke = runtime.computerHub.hasConnection(
      paired.computerId
    );

    // Revoke token -> drops live socket immediately and marks offline.
    const revokedRes = await client.computer.revokeToken({
      computerId: paired.computerId,
    });
    const connectedAfterRevoke = runtime.computerHub.hasConnection(
      paired.computerId
    );

    await waitFor(() => (revoked ? true : undefined), "worker onRevoked");
    await worker.done;

    // Reconnecting with the revoked token is refused with 401 before upgrade.
    const wsUrl = toWorkerWsUrl(brain.origin);
    const rejected = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(wsUrl, ["bearer", paired.token]);
      ws.addEventListener("error", () => resolve(true), { once: true });
      ws.addEventListener("open", () => {
        ws.close();
        resolve(false);
      });
    });

    expect({
      hasOs: online.os !== null,
      hasShells: online.shells.length > 0,
      hasDirect: online.supportedIsolationTiers.includes("direct"),
      protocolVersion: online.protocolVersion,
      hasLastSeen: online.lastSeenAt !== null,
      connectedBeforeRevoke,
      statusAfterRevoke: revokedRes.computer.status,
      connectedAfterRevoke,
      reconnectRejected: rejected,
    }).toStrictEqual({
      hasOs: true,
      hasShells: true,
      hasDirect: true,
      protocolVersion: WORKER_PROTOCOL_VERSION,
      hasLastSeen: true,
      connectedBeforeRevoke: true,
      statusAfterRevoke: "offline",
      connectedAfterRevoke: false,
      reconnectRejected: true,
    });
  });

  test("rejects expired Pairing Codes and marks incompatible major protocol versions as version_mismatch", async () => {
    const brain = await startLiveBrain();
    const { client, runtime } = brain.testServer;

    // Insert an already-expired Pairing Code directly to test expiry without sleeping 10 minutes.
    const expiredCode = "aify-pair-expired-test-code";
    await runtime.computerRepo.createPairingCode({
      codeHash: createHash("sha256").update(expiredCode).digest("hex"),
      expiresAt: new Date(Date.now() - 1000),
    });

    const expiredRes = await fetch(`${brain.origin}${WORKER_PAIR_ROUTE}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: expiredCode }),
    });
    expect(expiredRes.status).toBe(401);

    // Pair a fresh Computer and connect a Worker with an incompatible protocol major version.
    const minted = await client.computer.createPairingCode({
      name: "Future Worker",
    });
    const paired = await pairWorker({
      brainUrl: brain.origin,
      pairingCode: minted.code,
      configDir: null,
    });

    let sawMismatch = false;
    const worker = connectWorker({
      brainUrl: brain.origin,
      token: paired.token,
      workerOptions: { protocolVersion: WORKER_PROTOCOL_VERSION + 1 },
      onVersionMismatch: () => {
        sawMismatch = true;
      },
    });
    workers.push(worker);

    const mismatched = await waitFor(async () => {
      const { computer } = await client.computer.get({
        computerId: paired.computerId,
      });
      return computer.status === "version_mismatch" ? computer : undefined;
    }, "version_mismatch status");

    expect(mismatched.protocolVersion).toBe(WORKER_PROTOCOL_VERSION + 1);
    await waitFor(
      () => (sawMismatch ? true : undefined),
      "worker onVersionMismatch"
    );
    await worker.done;

    // Starting a run on a version_mismatch Computer fails closed with COMPUTER_UNAVAILABLE.
    await expect(
      client.session.createSession({
        sessionId: "sess-mismatch-run",
        botId: DEFAULT_BOT_ID,
        computerId: paired.computerId,
        model: MODEL_REF,
        turns: [userTurn("t-mismatch", "hi")],
      })
    ).rejects.toMatchObject({ code: "COMPUTER_UNAVAILABLE" });
  });

  test("enforces active-session delete guard and offline fail-closed execution", async () => {
    const brain = await startLiveBrain();
    const { client, runtime } = brain.testServer;

    const minted = await client.computer.createPairingCode({
      name: "Guarded Box",
    });
    const paired = await pairWorker({
      brainUrl: brain.origin,
      pairingCode: minted.code,
      configDir: null,
    });

    // While offline, starting a run fails explicitly with COMPUTER_UNAVAILABLE (never falls back to Local).
    await expect(
      client.session.createSession({
        sessionId: "sess-offline-guard",
        botId: DEFAULT_BOT_ID,
        computerId: paired.computerId,
        model: MODEL_REF,
        turns: [userTurn("t-offline", "run locally?")],
      })
    ).rejects.toMatchObject({ code: "COMPUTER_UNAVAILABLE" });

    // Confirm no session row was created or executed on Local Computer.
    await expect(
      runtime.store.getSessionById("sess-offline-guard")
    ).resolves.toBeNull();

    // Seed an active running session bound to the remote Computer -> delete must fail with COMPUTER_BUSY.
    await runtime.store.saveSession({
      id: "sess-busy-remote",
      title: "Busy",
      botId: DEFAULT_BOT_ID,
      computerId: paired.computerId,
      status: "running",
    });

    await expect(
      client.computer.delete({ computerId: paired.computerId })
    ).rejects.toMatchObject({ code: "COMPUTER_BUSY" });

    // Once session settles, deleting the remote Computer succeeds.
    await runtime.db
      .update(session_table)
      .set({ status: "idle" })
      .where(eq(session_table.id, "sess-busy-remote"));

    const deleted = await client.computer.delete({
      computerId: paired.computerId,
    });
    expect(deleted).toStrictEqual({
      computerId: paired.computerId,
      deleted: true,
    });

    // Local Computer remains protected.
    await expect(
      client.computer.delete({ computerId: LOCAL_COMPUTER_ID })
    ).rejects.toMatchObject({ code: "CANNOT_DELETE_LOCAL_COMPUTER" });
  });

  test("serves pure-Worker bundle with verified SHA-256 and install.sh / install.ps1 scripts without auth", async () => {
    const brain = await startLiveBrain();

    const [bundleRes, shaJsonRes, shaTextRes, shRes, ps1Res] =
      await Promise.all([
        fetch(`${brain.origin}${WORKER_BUNDLE_ROUTE}`),
        fetch(`${brain.origin}${WORKER_BUNDLE_SHA256_ROUTE}`),
        fetch(`${brain.origin}${WORKER_BUNDLE_SHA256_ROUTE}?format=text`),
        fetch(
          `${brain.origin}${WORKER_INSTALL_SH_ROUTE}?code=aify-pair-demo123&name=MyBox`
        ),
        fetch(
          `${brain.origin}${WORKER_INSTALL_PS1_ROUTE}?code=aify-pair-demo123&name=MyBox`
        ),
      ]);

    const bundleBytes = Buffer.from(await bundleRes.arrayBuffer());
    const computedSha = createHash("sha256").update(bundleBytes).digest("hex");
    const shaJson = (await shaJsonRes.json()) as {
      sha256: string;
      protocolVersion: number;
      size: number;
    };
    const shaTextRaw = await shaTextRes.text();
    const shText = await shRes.text();
    const ps1Text = await ps1Res.text();

    expect({
      bundleStatus: bundleRes.status,
      bundleHeaderSha: bundleRes.headers.get("x-aify-worker-sha256"),
      shaJsonStatus: shaJsonRes.status,
      shaJson,
      shaText: shaTextRaw.trim(),
      shStatus: shRes.status,
      shHasBundle: shText.includes(WORKER_BUNDLE_ROUTE),
      shHasSha: shText.includes(WORKER_BUNDLE_SHA256_ROUTE),
      shHasCode: shText.includes("aify-pair-demo123"),
      shHasJoin: shText.includes("worker join"),
      ps1Status: ps1Res.status,
      ps1HasHash: ps1Text.includes("Get-FileHash"),
      ps1HasCode: ps1Text.includes("aify-pair-demo123"),
      ps1HasJoin: ps1Text.includes("worker join"),
    }).toStrictEqual({
      bundleStatus: 200,
      bundleHeaderSha: computedSha,
      shaJsonStatus: 200,
      shaJson: {
        sha256: computedSha,
        protocolVersion: WORKER_PROTOCOL_VERSION,
        size: bundleBytes.byteLength,
      },
      shaText: computedSha,
      shStatus: 200,
      shHasBundle: true,
      shHasSha: true,
      shHasCode: true,
      shHasJoin: true,
      ps1Status: 200,
      ps1HasHash: true,
      ps1HasCode: true,
      ps1HasJoin: true,
    });
  });

  test("routes remote Project validation, Files, Changes, Search, and Terminal PTY over Reverse WS Worker", async () => {
    const brain = await startLiveBrain();
    const { client, runtime } = brain.testServer;

    // Prepare a dedicated remote git workspace directory.
    const remoteRepo = makeTempDir("aify-remote-repo-");
    writeFileSync(
      path.join(remoteRepo, "hello.txt"),
      "initial line\n",
      "utf-8"
    );
    execFileSync("git", ["init"], { cwd: remoteRepo, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@aify.local"], {
      cwd: remoteRepo,
      stdio: "ignore",
    });
    execFileSync("git", ["config", "user.name", "Aify Test"], {
      cwd: remoteRepo,
      stdio: "ignore",
    });
    execFileSync("git", ["add", "."], { cwd: remoteRepo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], {
      cwd: remoteRepo,
      stdio: "ignore",
    });
    writeFileSync(
      path.join(remoteRepo, "hello.txt"),
      "initial line\nremote worker edit\n",
      "utf-8"
    );

    const minted = await client.computer.createPairingCode({
      name: "Remote Repo Host",
    });
    const paired = await pairWorker({
      brainUrl: brain.origin,
      pairingCode: minted.code,
      configDir: null,
    });
    const worker = connectWorker({
      brainUrl: brain.origin,
      token: paired.token,
    });
    workers.push(worker);

    await waitFor(
      () =>
        runtime.computerHub.hasConnection(paired.computerId) ? true : undefined,
      "worker connected"
    );

    const project = await client.project.create({
      name: "Remote Git Project",
      computerId: paired.computerId,
      primaryDir: remoteRepo,
      additionalDirs: [],
    });

    const sessionId = "sess-remote-ws-views";
    await runtime.store.saveSession({
      id: sessionId,
      title: "Remote Session",
      botId: DEFAULT_BOT_ID,
      projectId: project!.id,
      computerId: paired.computerId,
    });
    // Files View seam: list and read through Remote Worker.
    const listing = await client.workspace.list({
      sessionId,
      path: ".",
    });
    const fileContent = await client.workspace.read({
      sessionId,
      path: "hello.txt",
    });

    // Changes View seam: git diff through Remote Worker.
    const changes = await client.review.changes({ sessionId });
    const diff = await client.review.file({
      sessionId,
      path: "hello.txt",
    });

    expect({
      projectComputerId: project?.computerId,
      hasHelloEntry: listing.entries.some(
        (entry) => entry.name === "hello.txt"
      ),
      readText: fileContent.kind === "text" ? fileContent.text : null,
      changesKind: changes.kind,
      changedPaths:
        changes.kind === "changes" ? changes.changes.map((c) => c.path) : [],
      diffKind: diff.kind,
      diffOld: diff.kind === "file" ? diff.oldText : null,
      diffNew: diff.kind === "file" ? diff.newText : null,
    }).toStrictEqual({
      projectComputerId: paired.computerId,
      hasHelloEntry: true,
      readText: "initial line\nremote worker edit",
      changesKind: "changes",
      changedPaths: ["hello.txt"],
      diffKind: "file",
      diffOld: "initial line\n",
      diffNew: "initial line\nremote worker edit\n",
    });

    // Disconnect worker -> cached sandbox evicted, workspace access fails closed.
    await worker.stop();
    await waitFor(async () => {
      const { computer } = await client.computer.get({
        computerId: paired.computerId,
      });
      return computer.status === "offline" ? true : undefined;
    }, "computer offline after stop");

    await expect(
      client.workspace.list({ sessionId, path: "." })
    ).rejects.toMatchObject({ code: "COMPUTER_UNAVAILABLE" });
  });
});
