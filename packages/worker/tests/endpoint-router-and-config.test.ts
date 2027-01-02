import {
  mkdtempSync,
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
import {
  EndpointRouter,
  probeBrainEndpoint,
  selectBestEndpoint,
  WORKER_ENDPOINT_PRIORITY,
} from "../src/endpoint-router";
import type { WorkerEndpointCandidate } from "../src/endpoint-router";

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
