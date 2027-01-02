import { generateKeyPairSync, sign } from "node:crypto";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import {
  readWorkerConfig,
  resolveWorkerConfigPath,
  writeWorkerConfig,
} from "../src/config";
import type { WorkerConfig } from "../src/config";
import { connectWorker } from "../src/connector";
import {
  EndpointRouter,
  probeBrainEndpoint,
  selectBestEndpoint,
  WORKER_ENDPOINT_PRIORITY,
} from "../src/endpoint-router";
import type { WorkerEndpointCandidate } from "../src/endpoint-router";
import { buildBrainHealthChallengeMessage } from "../src/protocol";

interface FakeHealthServer {
  readonly url: string;
  close(): Promise<void>;
}

async function startHealthServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<FakeHealthServer> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const addr = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(addr.port)}`,
    async close() {
      server.closeIdleConnections();
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

describe("WorkerConfig v2 and EndpointRouter (AIFY0-341)", () => {
  const tempDirs: string[] = [];
  const servers: FakeHealthServer[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.close()));
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const makeTempDir = (): string => {
    const dir = mkdtempSync(path.join(tmpdir(), "aify-worker-v2-"));
    tempDirs.push(dir);
    return dir;
  };

  test("atomically persists WorkerConfig v2 with 0o600 permissions and migrates legacy v1 configs", async () => {
    const dir = makeTempDir();
    const writtenPath = await writeWorkerConfig(
      {
        version: 2,
        brainId: "aify_br_sample1234567890",
        brainPublicKey: "ed25519-pub-key",
        endpoints: [
          {
            kind: "public",
            url: "https://brain.example.com",
            priority: WORKER_ENDPOINT_PRIORITY.public,
          },
          {
            kind: "lan",
            url: "http://192.168.1.10:18086",
            priority: WORKER_ENDPOINT_PRIORITY.lan,
          },
        ],
        computerId: "comp-1",
        token: "aify_ct_secret",
        name: "Mac Mini",
        brainUrl: "http://192.168.1.10:18086",
      },
      dir
    );

    const fileMode =
      process.platform === "win32" ? 0o600 : statSync(writtenPath).mode & 0o777;
    const loaded = await readWorkerConfig(dir);

    // Legacy v1 config file upgrades transparently in memory.
    const legacyDir = makeTempDir();
    const legacyPath = resolveWorkerConfigPath(legacyDir);
    writeFileSync(
      legacyPath,
      JSON.stringify({
        brainUrl: "http://192.168.1.50:18086",
        computerId: "comp-legacy",
        token: "aify_ct_legacy",
        name: "Legacy Box",
      }),
      "utf-8"
    );
    const upgraded = await readWorkerConfig(legacyDir);

    expect({
      pathMatches: writtenPath === resolveWorkerConfigPath(dir),
      fileMode,
      version: loaded?.version,
      brainId: loaded?.brainId,
      brainPublicKey: loaded?.brainPublicKey,
      sortedKinds: loaded?.endpoints.map((ep) => ep.kind),
      endsWithNewline: readFileSync(writtenPath, "utf-8").endsWith("\n"),
    }).toStrictEqual({
      pathMatches: true,
      fileMode: 0o600,
      version: 2,
      brainId: "aify_br_sample1234567890",
      brainPublicKey: "ed25519-pub-key",
      sortedKinds: ["lan", "public"],
      endsWithNewline: true,
    });

    expect(upgraded).toMatchObject({
      version: 2,
      brainId: "",
      brainUrl: "http://192.168.1.50:18086",
      computerId: "comp-legacy",
      endpoints: [
        {
          kind: "lan",
          url: "http://192.168.1.50:18086",
          priority: WORKER_ENDPOINT_PRIORITY.lan,
        },
      ],
    });
  });

  test("rejects spoofed endpoints whose /health.brainId does not match expectedBrainId", async () => {
    const spoofed = await startHealthServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, brainId: "aify_br_spoofed" }));
        return;
      }
      res.writeHead(404).end();
    });
    servers.push(spoofed);

    const candidate: WorkerEndpointCandidate = {
      kind: "lan",
      url: spoofed.url,
      priority: WORKER_ENDPOINT_PRIORITY.lan,
    };

    const probe = await probeBrainEndpoint(candidate, {
      expectedBrainId: "aify_br_expected",
    });
    const selected = await selectBestEndpoint([candidate], {
      expectedBrainId: "aify_br_expected",
    });

    expect(probe).toMatchObject({
      ok: false,
      reason: "brain_id_mismatch",
      actualBrainId: "aify_br_spoofed",
    });
    expect(selected).toBeNull();
  });

  test("prefers lan > tailnet > public and fails over automatically when higher-priority route dies", async () => {
    const brainId = "aify_br_real_brain";
    const lanServer = await startHealthServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, brainId, protocolVersion: 1 }));
    });
    const tailnetServer = await startHealthServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, brainId, protocolVersion: 1 }));
    });
    const publicServer = await startHealthServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, brainId, protocolVersion: 1 }));
    });
    servers.push(lanServer, tailnetServer, publicServer);

    const router = new EndpointRouter({
      brainId,
      endpoints: [
        { kind: "public", url: publicServer.url, priority: 30 },
        { kind: "tailnet", url: tailnetServer.url, priority: 20 },
        { kind: "lan", url: lanServer.url, priority: 10 },
      ],
    });

    // All three healthy -> LAN wins strictly.
    const first = await router.selectRoute();
    // LAN dies -> Tailnet wins.
    await lanServer.close();
    const second = await router.selectRoute();
    // Tailnet dies -> Public wins.
    await tailnetServer.close();
    const third = await router.selectRoute();

    expect({
      firstKind: first?.candidate.kind,
      firstUrl: first?.candidate.url,
      secondKind: second?.candidate.kind,
      secondUrl: second?.candidate.url,
      thirdKind: third?.candidate.kind,
      thirdUrl: third?.candidate.url,
    }).toStrictEqual({
      firstKind: "lan",
      firstUrl: lanServer.url,
      secondKind: "tailnet",
      secondUrl: tailnetServer.url,
      thirdKind: "public",
      thirdUrl: publicServer.url,
    });
  });

  test("verifies signed /health challenges, rejects unsigned or wrongly keyed responses, and wires the check into connectWorker", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const publicKeyDer = Buffer.from(
      publicKey.export({ type: "spki", format: "der" })
    ).toString("base64url");
    const wrongPublicKeyDer = Buffer.from(
      generateKeyPairSync("ed25519").publicKey.export({
        type: "spki",
        format: "der",
      })
    ).toString("base64url");
    const brainId = "aify_br_signed_brain";
    const state: { signed: boolean } = { signed: true };

    const healthServer = await startHealthServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname !== "/health") {
        res.writeHead(404).end();
        return;
      }
      const challenge = url.searchParams.get("challenge") ?? "";
      const body: Record<string, unknown> = {
        ok: true,
        brainId,
        protocolVersion: 1,
      };
      if (state.signed && challenge.length > 0) {
        body.challenge = challenge;
        body.signature = sign(
          null,
          Buffer.from(
            buildBrainHealthChallengeMessage(brainId, challenge),
            "utf-8"
          ),
          privateKey
        ).toString("base64url");
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    });
    servers.push(healthServer);

    const candidate: WorkerEndpointCandidate = {
      kind: "lan",
      url: healthServer.url,
      priority: WORKER_ENDPOINT_PRIORITY.lan,
    };
    const valid = await probeBrainEndpoint(candidate, {
      expectedBrainId: brainId,
      expectedBrainPublicKey: publicKeyDer,
    });
    const wrongKey = await probeBrainEndpoint(candidate, {
      expectedBrainId: brainId,
      expectedBrainPublicKey: wrongPublicKeyDer,
    });
    const router = new EndpointRouter({ brainId, endpoints: [candidate] });
    const routed = await router.selectRoute({
      expectedBrainPublicKey: publicKeyDer,
    });

    state.signed = false;
    const unsigned = await probeBrainEndpoint(candidate, {
      expectedBrainId: brainId,
      expectedBrainPublicKey: publicKeyDer,
    });
    const selectedRoutes: string[] = [];
    const worker = connectWorker({
      brainId,
      brainPublicKey: publicKeyDer,
      endpoints: [candidate],
      token: "worker-token",
      name: "Signed Worker",
      configDir: null,
      initialRetryMs: 20,
      maxRetryMs: 20,
      onRouteSelected: (route) => {
        selectedRoutes.push(route.url);
      },
    });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 150);
    });
    await worker.stop();

    expect({
      valid: valid.ok,
      wrongKey: wrongKey.ok ? null : wrongKey.reason,
      routedUrl: routed?.candidate.url ?? null,
      unsigned: unsigned.ok ? null : unsigned.reason,
      selectedRoutes,
    }).toStrictEqual({
      valid: true,
      wrongKey: "invalid_signature",
      routedUrl: healthServer.url,
      unsigned: "invalid_signature",
      selectedRoutes: [],
    });
  });

  test("keeps config.json parseable with 0o600 permissions and no temp files under concurrent writes", async () => {
    const dir = makeTempDir();
    const configPath = resolveWorkerConfigPath(dir);
    const writes = Array.from({ length: 12 }, (_, index) =>
      writeWorkerConfig(
        {
          version: 2,
          brainId: "aify_br_concurrent_writes",
          brainPublicKey: "ed25519-public-key",
          endpoints: [
            {
              kind: "lan",
              url: `http://192.168.1.${String(index + 10)}:18086`,
              priority: WORKER_ENDPOINT_PRIORITY.lan,
            },
          ],
          computerId: "comp-concurrent",
          token: `aify_ct_concurrent_${String(index)}`,
          name: `Worker ${String(index)}`,
          brainUrl: `http://192.168.1.${String(index + 10)}:18086`,
        },
        dir
      )
    );

    const writtenPaths = await Promise.all(writes);
    const finalConfig = JSON.parse(
      readFileSync(configPath, "utf-8")
    ) as WorkerConfig;
    const mode =
      process.platform === "win32" ? 0o600 : statSync(configPath).mode & 0o777;
    const leftovers = readdirSync(dir).filter((name) => name !== "config.json");

    expect({
      samePath: writtenPaths.every((filePath) => filePath === configPath),
      mode,
      version: finalConfig.version,
      brainId: finalConfig.brainId,
      validName: /^Worker \d+$/u.test(finalConfig.name),
      endpointCount: finalConfig.endpoints.length,
      leftovers,
    }).toStrictEqual({
      samePath: true,
      mode: 0o600,
      version: 2,
      brainId: "aify_br_concurrent_writes",
      validName: true,
      endpointCount: 1,
      leftovers: [],
    });
  });

  test("pins brainId once populated and ignores attempts to overwrite it via update()", () => {
    const router = new EndpointRouter({
      endpoints: [
        { kind: "lan", url: "http://192.168.1.50:18086", priority: 10 },
      ],
    });
    router.update({ brainId: "aify_br_initial_pin" });
    const afterBackfill = router.brainId;

    router.update({ brainId: "aify_br_spoofed_rebind" });
    const afterAttemptedOverwrite = router.brainId;

    expect({ afterBackfill, afterAttemptedOverwrite }).toStrictEqual({
      afterBackfill: "aify_br_initial_pin",
      afterAttemptedOverwrite: "aify_br_initial_pin",
    });
  });
});
