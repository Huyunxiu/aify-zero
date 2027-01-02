import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createPublicKey, verify } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import type { Server } from "node:http";
import type { NetworkInterfaceInfo } from "node:os";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { serve } from "@hono/node-server";
import type { ServerType } from "@hono/node-server";
import {
  BRAIN_ID_PREFIX,
  DISABLE_MDNS_ENV,
} from "@workspace/shared/brain-access";
import {
  buildBrainHealthChallengeMessage,
  connectWorker,
  pairWorker,
  readWorkerConfig,
  WORKER_PROTOCOL_VERSION,
} from "@workspace/worker";
import type { ConnectedWorkerHandle } from "@workspace/worker";
import { afterEach, describe, expect, test } from "vitest";

import { createApp } from "../src/app";
import {
  deriveBrainId,
  loadOrCreateBrainIdentity,
} from "../src/network/brain-identity";
import {
  buildMdnsTxtEntries,
  encodeMdnsResponse,
  MDNS_SERVICE_TYPE,
  startMdnsAdvertiser,
} from "../src/network/mdns";
import type { MdnsUdpSocket } from "../src/network/mdns";
import {
  readNetworkAccessConfig,
  writeNetworkAccessConfig,
} from "../src/network/network-access";
import { discoverLocalNetworkInterfaces } from "../src/network/network-interfaces";
import { parseTailscaleServeStatus } from "../src/network/tailscale";
import { startServer } from "../src/serve";
import type { ServerHandle } from "../src/serve";
import { attachWebSocket } from "../src/ws";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const WORKER_BUNDLE = path.join(REPO_ROOT, "packages/worker/dist/worker.mjs");

const mockIface = (
  address: string,
  internal = false
): NetworkInterfaceInfo => ({
  address,
  netmask: "255.255.255.0",
  family: "IPv4",
  mac: "00:00:00:00:00:00",
  internal,
  cidr: `${address}/24`,
});

const fakeLanAndTailnetInterfaces = () => [
  {
    kind: "lan" as const,
    address: "192.168.1.42",
    interfaceName: "en0",
    label: "en0 (192.168.1.42)",
  },
  {
    kind: "tailnet" as const,
    address: "100.100.20.30",
    interfaceName: "utun4",
    label: "Tailscale (100.100.20.30)",
  },
];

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
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 40);
    });
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function stopChild(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null) {
    return;
  }
  const { promise, resolve } = Promise.withResolvers<undefined>();
  let settled = false;
  const finish = (): void => {
    if (settled) {
      return;
    }
    settled = true;
    clearTimeout(timer);
    resolve(undefined);
  };
  const timer = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch {
      // Ignore already-exited child.
    }
    finish();
  }, 3000);
  child.once("exit", finish);
  child.kill("SIGTERM");
  await promise;
}

function createFakeMdnsSocket(): {
  readonly socket: MdnsUdpSocket;
  readonly sentPackets: Buffer[];
  emitMessage: (packet: Buffer) => void;
} {
  const sentPackets: Buffer[] = [];
  const messageListeners: ((msg: Buffer) => void)[] = [];
  const socket: MdnsUdpSocket = {
    bind(_port: number, cb?: () => void): void {
      queueMicrotask(() => cb?.());
    },
    addMembership(): void {},
    setMulticastTTL(): void {},
    setMulticastLoopback(): void {},
    send(
      msg: Uint8Array,
      _port: number,
      _addr: string,
      cb?: (err: Error | null) => void
    ): void {
      sentPackets.push(Buffer.from(msg));
      cb?.(null);
    },
    on(event: "message" | "error", listener: unknown) {
      if (event === "message") {
        messageListeners.push(listener as (msg: Buffer) => void);
      }
      return socket;
    },
    close(cb?: () => void): void {
      cb?.();
    },
  };
  return {
    socket,
    sentPackets,
    emitMessage: (packet: Buffer) => {
      for (const listener of messageListeners) {
        listener(packet);
      }
    },
  };
}

describe("Brain Identity, Reachable Endpoints, mDNS, and Multi-Route Worker Failover (AIFY0-341)", () => {
  const tempDirs: string[] = [];
  const servers: ServerHandle[] = [];
  const testServers: TestServer[] = [];
  const workers: ConnectedWorkerHandle[] = [];
  const children: ChildProcess[] = [];

  afterEach(async () => {
    await Promise.all(children.splice(0).map((child) => stopChild(child)));
    await Promise.all(workers.splice(0).map((worker) => worker.stop()));
    await Promise.all(servers.splice(0).map((server) => server.close()));
    await Promise.all(testServers.splice(0).map((ts) => ts.close()));
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const makeTempDir = (prefix: string): string => {
    const dir = mkdtempSync(path.join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };

  test("generates permanent cryptographic Brain Identity (0o600) and keeps brainId stable across restarts", async () => {
    const dir = makeTempDir("aify-brain-id-");
    const identityPath = path.join(dir, "brain-identity.json");

    const first = await loadOrCreateBrainIdentity(identityPath);
    const second = await loadOrCreateBrainIdentity(identityPath);
    const fileMode =
      process.platform === "win32"
        ? 0o600
        : statSync(identityPath).mode & 0o777;

    // Verify /health exposes brainId and protocolVersion across real server restarts.
    const dataDir = makeTempDir("aify-brain-restart-");
    const dbFile = path.join(dataDir, "brain.db");
    const env = {
      DATABASE_URL: `file:${dbFile}`,
      [DISABLE_MDNS_ENV]: "1",
    };

    const run1 = await startServer({
      host: "127.0.0.1",
      port: 0,
      dataDir,
      webRoot: null,
      env,
      enableMdns: false,
    });
    servers.push(run1);
    const healthRes1 = await fetch(`${run1.origin}/health`);
    const health1 = (await healthRes1.json()) as {
      ok: boolean;
      brainId: string;
      protocolVersion: number;
    };
    await run1.close();
    servers.pop();

    const run2 = await startServer({
      host: "127.0.0.1",
      port: 0,
      dataDir,
      webRoot: null,
      env,
      enableMdns: false,
    });
    servers.push(run2);
    const healthRes2 = await fetch(`${run2.origin}/health`);
    const health2 = (await healthRes2.json()) as {
      ok: boolean;
      brainId: string;
      protocolVersion: number;
    };

    expect({
      hasPrefix: first.brainId.startsWith(BRAIN_ID_PREFIX),
      matchesDerived: first.brainId === deriveBrainId(first.ed25519.publicKey),
      stableOnReload: second.brainId === first.brainId,
      fileMode,
      health1Ok: health1.ok,
      health1Prefix: health1.brainId.startsWith(BRAIN_ID_PREFIX),
      health1Protocol: health1.protocolVersion,
      healthStableAcrossRestart: health2.brainId === health1.brainId,
    }).toStrictEqual({
      hasPrefix: true,
      matchesDerived: true,
      stableOnReload: true,
      fileMode: 0o600,
      health1Ok: true,
      health1Prefix: true,
      health1Protocol: WORKER_PROTOCOL_VERSION,
      healthStableAcrossRestart: true,
    });
  });

  test("creates one Brain Identity under concurrent first starts and leaves no temp files", async () => {
    const dir = makeTempDir("aify-brain-concurrent-");
    const identityPath = path.join(dir, "brain-identity.json");

    const identities = await Promise.all(
      Array.from({ length: 8 }, () => loadOrCreateBrainIdentity(identityPath))
    );
    const onDisk = JSON.parse(readFileSync(identityPath, "utf-8")) as {
      brainId: string;
    };
    const leftovers = readdirSync(dir).filter(
      (name) => name !== "brain-identity.json"
    );
    const fileMode =
      process.platform === "win32"
        ? 0o600
        : statSync(identityPath).mode & 0o777;

    expect({
      uniqueIds: new Set(identities.map((entry) => entry.brainId)).size,
      allMatchDisk: identities.every(
        (entry) => entry.brainId === onDisk.brainId
      ),
      fileMode,
      leftovers,
    }).toStrictEqual({
      uniqueIds: 1,
      allMatchDisk: true,
      fileMode: 0o600,
      leftovers: [],
    });
  });

  test("signs /health challenges with the Ed25519 Brain key and rejects malformed challenges", async () => {
    const dir = makeTempDir("aify-signed-health-");
    const dataDir = path.join(dir, "data");
    const env = {
      DATABASE_URL: `file:${path.join(dir, "brain.db")}`,
      [DISABLE_MDNS_ENV]: "1",
    };
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      dataDir,
      webRoot: null,
      env,
      enableMdns: false,
    });
    servers.push(server);

    const identity = JSON.parse(
      readFileSync(path.join(dataDir, "brain-identity.json"), "utf-8")
    ) as {
      readonly brainId: string;
      readonly ed25519: { readonly publicKey: string };
    };
    const challenge = "challenge_1234567890";
    const signedResponse = await fetch(
      `${server.origin}/health?challenge=${challenge}`
    );
    const signedBody = (await signedResponse.json()) as {
      ok: boolean;
      brainId: string;
      challenge?: string;
      signature?: string;
    };
    const publicKey = createPublicKey({
      key: Buffer.from(identity.ed25519.publicKey, "base64url"),
      format: "der",
      type: "spki",
    });
    const verified =
      signedBody.challenge === challenge &&
      signedBody.signature !== undefined &&
      verify(
        null,
        Buffer.from(
          buildBrainHealthChallengeMessage(identity.brainId, challenge),
          "utf-8"
        ),
        publicKey,
        Buffer.from(signedBody.signature, "base64url")
      );
    const plainResponse = await fetch(`${server.origin}/health`);
    const plainBody = (await plainResponse.json()) as Record<string, unknown>;
    const badResponse = await fetch(`${server.origin}/health?challenge=bad`);

    expect({
      signedStatus: signedResponse.status,
      ok: signedBody.ok,
      brainIdMatches: signedBody.brainId === identity.brainId,
      verified,
      plainHasSignature: "signature" in plainBody,
      badStatus: badResponse.status,
    }).toStrictEqual({
      signedStatus: 200,
      ok: true,
      brainIdMatches: true,
      verified: true,
      plainHasSignature: false,
      badStatus: 400,
    });
  });

  test("writes network-access.json atomically under concurrent updates", async () => {
    const dir = makeTempDir("aify-network-concurrent-");
    const filePath = path.join(dir, "network-access.json");
    const updates = Array.from({ length: 10 }, (_, index) => ({
      version: 1 as const,
      lanAccessEnabled: index % 2 === 0,
      fixedPort: 18_086 + index,
      mdnsEnabled: true,
      customPublicOrigin: null,
      relays: [],
    }));

    await Promise.all(
      updates.map((config) => writeNetworkAccessConfig(filePath, config))
    );
    const loaded = await readNetworkAccessConfig(filePath);
    const leftovers = readdirSync(dir).filter(
      (name) => name !== "network-access.json"
    );
    const fileMode =
      process.platform === "win32" ? 0o600 : statSync(filePath).mode & 0o777;

    expect({
      fileMode,
      version: loaded.version,
      fixedPortMatches: updates.some(
        (entry) => entry.fixedPort === loaded.fixedPort
      ),
      leftovers,
    }).toStrictEqual({
      fileMode: 0o600,
      version: 1,
      fixedPortMatches: true,
      leftovers: [],
    });
  });

  test("filters Docker/VM/link-local virtual NICs, classifies Tailscale CGNAT, and parses tailscale serve status", () => {
    const discovered = discoverLocalNetworkInterfaces({
      lo0: [mockIface("127.0.0.1", true)],
      docker0: [mockIface("172.17.0.1")],
      "br-9c12ab34": [mockIface("172.18.0.1")],
      veth1a2b3c: [mockIface("10.88.0.2")],
      vmnet8: [mockIface("192.168.145.1")],
      vboxnet0: [mockIface("192.168.56.1")],
      awdl0: [mockIface("169.254.12.34")],
      utun4: [mockIface("100.101.202.5")],
      // Non-Tailscale VPN tunnel is filtered out.
      utun5: [mockIface("10.200.0.1")],
      en0: [mockIface("192.168.1.42")],
      // Link-local IPv4 is filtered out.
      en1: [mockIface("169.254.88.1")],
    });

    const serveJson = JSON.stringify({
      Web: {
        "mac-studio.tail1234.ts.net:443": {
          Handlers: {
            "/": { Proxy: "http://127.0.0.1:18086" },
          },
        },
        "other-service.tail1234.ts.net:8443": {
          Handlers: {
            "/": { Proxy: "http://127.0.0.1:9999" },
          },
        },
      },
    });

    expect({
      discovered,
      serveMatch: parseTailscaleServeStatus(serveJson, [18_086]),
      serveMiss: parseTailscaleServeStatus(serveJson, [3000]),
    }).toStrictEqual({
      discovered: [
        {
          kind: "lan",
          address: "192.168.1.42",
          interfaceName: "en0",
          label: "en0 (192.168.1.42)",
        },
        {
          kind: "tailnet",
          address: "100.101.202.5",
          interfaceName: "utun4",
          label: "Tailscale (100.101.202.5)",
        },
      ],
      serveMatch: ["https://mac-studio.tail1234.ts.net"],
      serveMiss: [],
    });
  });

  test("advertises _aify-brain._tcp.local mDNS PTR/SRV/TXT/A records, answers queries, and sends goodbye on stop", async () => {
    const fake = createFakeMdnsSocket();
    const descriptor = {
      brainId: "aify_br_mdns_test_1234",
      name: "Studio Mac",
      port: 18_086,
      addresses: ["192.168.1.42"],
      hostname: "studio-mac.local",
    };

    const handle = await startMdnsAdvertiser(descriptor, {
      createSocket: () => fake.socket,
    });
    const activeBeforeStop = handle.active;
    const countAfterStart = fake.sentPackets.length;
    const announcementText = fake.sentPackets[0]!.toString("utf-8");
    const txtComplete = buildMdnsTxtEntries(descriptor).every((entry) =>
      announcementText.includes(entry)
    );

    // Simulate incoming PTR query for `_aify-brain._tcp.local` (QDCOUNT=1, PTR=12, IN=1).
    const queryHeader = Buffer.alloc(12);
    queryHeader.writeUInt16BE(1, 4);
    const qname = Buffer.concat([
      Buffer.from([11]),
      Buffer.from("_aify-brain"),
      Buffer.from([4]),
      Buffer.from("_tcp"),
      Buffer.from([5]),
      Buffer.from("local"),
      Buffer.from([0]),
    ]);
    const qtail = Buffer.alloc(4);
    qtail.writeUInt16BE(12, 0);
    qtail.writeUInt16BE(1, 2);
    fake.emitMessage(Buffer.concat([queryHeader, qname, qtail]));
    const countAfterQuery = fake.sentPackets.length;

    await handle.stop();

    expect({
      activeBeforeStop,
      serviceType: handle.serviceType,
      countAfterStart,
      txtComplete,
      hasServiceLabel: announcementText.includes("_aify-brain"),
      countAfterQuery,
      activeAfterStop: handle.active,
      countAfterStop: fake.sentPackets.length,
      goodbyeMatches: fake.sentPackets[2]!.equals(
        encodeMdnsResponse(descriptor, 0)
      ),
    }).toStrictEqual({
      activeBeforeStop: true,
      serviceType: MDNS_SERVICE_TYPE,
      countAfterStart: 1,
      txtComplete: true,
      hasServiceLabel: true,
      countAfterQuery: 2,
      activeAfterStop: false,
      countAfterStop: 3,
      goodbyeMatches: true,
    });
  });

  test("never lies about reachability on loopback, unifies pairing and Sign-in Link origins, and honors AIFY_PUBLIC_ORIGIN override", async () => {
    const ts = await createTestServer("aify-access-truth-", {
      brainAccessOverrides: {
        discoverInterfaces: fakeLanAndTailnetInterfaces,
        detectTailscaleServe: () => Promise.resolve([]),
        probePort: (_host, port) => Promise.resolve(port === 18_087),
      },
    });
    testServers.push(ts);

    const initial = await ts.client.network.getAccess();
    const lanBefore = initial.endpoints.find((ep) => ep.kind === "lan");
    const tailnetBefore = initial.endpoints.find((ep) => ep.kind === "tailnet");

    const afterLan = await ts.client.network.updateAccess({
      lanAccessEnabled: true,
      relays: [
        {
          id: "relay-1",
          url: "wss://relay.example.com/ws",
          enabled: true,
          label: "Backup Relay",
        },
      ],
    });
    const relayEndpoint = afterLan.endpoints.find((ep) => ep.kind === "relay");
    const persisted = await readNetworkAccessConfig(
      ts.runtime.paths.getNetworkAccessPath()
    );
    const pairing = await ts.client.computer.createPairingCode({
      name: "Work Mac",
    });
    const signIn = await ts.client.auth.mintTicket({ name: "Phone" });

    // AIFY_PUBLIC_ORIGIN keeps highest precedence over LAN, tailscale serve, and customPublicOrigin.
    const tsPublic = await createTestServer("aify-access-env-", {
      env: { AIFY_PUBLIC_ORIGIN: "https://brain.example.com" },
      brainAccessOverrides: {
        discoverInterfaces: fakeLanAndTailnetInterfaces,
        detectTailscaleServe: () =>
          Promise.resolve(["https://mac.tail1234.ts.net"]),
      },
    });
    testServers.push(tsPublic);
    await tsPublic.client.network.updateAccess({
      customPublicOrigin: "https://custom.example.com",
    });
    const envSnap = await tsPublic.client.network.getAccess();
    const envPair = await tsPublic.client.computer.createPairingCode({});
    const envSignIn = await tsPublic.client.auth.mintTicket({ name: "Web" });

    expect({
      initialMode: initial.accessMode,
      initialLanEnabled: initial.lanAccessEnabled,
      initialHasExternal: initial.hasExternalReachableEndpoint,
      initialRecommended: initial.recommendedEndpoint,
      lanBeforeReachable: lanBefore?.reachable,
      lanBeforeReason: lanBefore?.unavailableReason,
      tailnetBeforeReachable: tailnetBefore?.reachable,
      tailnetBeforeReason: tailnetBefore?.unavailableReason,
    }).toStrictEqual({
      initialMode: "loopback_only",
      initialLanEnabled: false,
      initialHasExternal: false,
      initialRecommended: null,
      lanBeforeReachable: false,
      lanBeforeReason: "loopback_only",
      tailnetBeforeReachable: false,
      tailnetBeforeReason: "loopback_only",
    });

    expect({
      afterMode: afterLan.accessMode,
      fixedPort: afterLan.fixedPort,
      hasExternal: afterLan.hasExternalReachableEndpoint,
      recommendedUrl: afterLan.recommendedEndpoint?.url,
      relayUrl: relayEndpoint?.url,
      relayReachable: relayEndpoint?.reachable,
      relayReason: relayEndpoint?.unavailableReason,
      persistedLan: persisted.lanAccessEnabled,
      persistedPort: persisted.fixedPort,
      persistedRelays: persisted.relays.length,
      pairingOrigin: pairing.brainOrigin,
      signInOrigin: new URL(signIn.url).origin,
    }).toStrictEqual({
      afterMode: "lan",
      fixedPort: 18_087,
      hasExternal: true,
      recommendedUrl: "http://192.168.1.42:18087",
      relayUrl: "wss://relay.example.com/ws",
      relayReachable: false,
      relayReason: "relay_disconnected",
      persistedLan: true,
      persistedPort: 18_087,
      persistedRelays: 1,
      pairingOrigin: "http://192.168.1.42:18087",
      signInOrigin: "http://192.168.1.42:18087",
    });

    expect({
      envRecommendedUrl: envSnap.recommendedEndpoint?.url,
      envRecommendedSource: envSnap.recommendedEndpoint?.source,
      envPairOrigin: envPair.brainOrigin,
      envSignInOrigin: new URL(envSignIn.url).origin,
    }).toStrictEqual({
      envRecommendedUrl: "https://brain.example.com",
      envRecommendedSource: "env",
      envPairOrigin: "https://brain.example.com",
      envSignInOrigin: "https://brain.example.com",
    });
  });

  test("locks fixed LAN port across real server restarts when enabled via API", async () => {
    const dataDir = makeTempDir("aify-fixed-port-");
    const dbFile = path.join(dataDir, "brain.db");
    const env = {
      DATABASE_URL: `file:${dbFile}`,
      [DISABLE_MDNS_ENV]: "1",
    };

    const run1 = await startServer({
      host: "127.0.0.1",
      port: 0,
      dataDir,
      webRoot: null,
      env,
      enableMdns: false,
    });
    servers.push(run1);

    const signInUrl = await run1.signInUrl();
    const ticket = new URL(signInUrl!).searchParams.get("ticket")!;
    const signInRes = await fetch(`${run1.origin}/api/auth/redeem`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ticket}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "test-device" }),
    });
    const { token } = (await signInRes.json()) as { token: string };

    const updateRes = await fetch(
      `${run1.origin}/api/rpc/network/updateAccess`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ json: { lanAccessEnabled: true } }),
      }
    );
    const updatedBody = (await updateRes.json()) as {
      json: { fixedPort: number; lanAccessEnabled: boolean; brainId: string };
    };
    const lockedPort = updatedBody.json.fixedPort;

    const lanHealthRes = await fetch(
      `http://127.0.0.1:${String(lockedPort)}/health`
    );
    const lanHealth = (await lanHealthRes.json()) as {
      ok: boolean;
      brainId: string;
    };

    await run1.close();
    servers.pop();

    // Restart without explicit host/port -> binds 0.0.0.0 on the exact same fixed port.
    const run2 = await startServer({
      dataDir,
      webRoot: null,
      env,
      enableMdns: false,
    });
    servers.push(run2);

    expect({
      updateStatus: updateRes.status,
      portInRange: lockedPort >= 18_086,
      lanEnabled: updatedBody.json.lanAccessEnabled,
      lanHealthOk: lanHealth.ok,
      lanHealthMatchesBrain: lanHealth.brainId === updatedBody.json.brainId,
      restartHost: run2.host,
      restartPort: run2.port,
      restartOrigin: run2.origin,
    }).toStrictEqual({
      updateStatus: 200,
      portInRange: true,
      lanEnabled: true,
      lanHealthOk: true,
      lanHealthMatchesBrain: true,
      restartHost: "0.0.0.0",
      restartPort: lockedPort,
      restartOrigin: `http://127.0.0.1:${String(lockedPort)}`,
    });
  });

  test("serializes concurrent LAN toggles, closes secondary listener on disable, and stays honest when explicitly bound to 127.0.0.1", async () => {
    const dataDir = makeTempDir("aify-lan-lifecycle-");
    const dbFile = path.join(dataDir, "brain.db");
    const env = {
      DATABASE_URL: `file:${dbFile}`,
      [DISABLE_MDNS_ENV]: "1",
    };

    const run1 = await startServer({
      host: "127.0.0.1",
      port: 0,
      dataDir,
      webRoot: null,
      env,
      enableMdns: false,
    });
    servers.push(run1);

    const signInUrl = await run1.signInUrl();
    const ticket = new URL(signInUrl!).searchParams.get("ticket")!;
    const signInRes = await fetch(`${run1.origin}/api/auth/redeem`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ticket}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "lifecycle-device" }),
    });
    const { token } = (await signInRes.json()) as { token: string };

    const updateAccess = async (patch: Record<string, unknown>) => {
      const res = await fetch(`${run1.origin}/api/rpc/network/updateAccess`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ json: patch }),
      });
      return (await res.json()) as {
        json: {
          fixedPort: number | null;
          lanAccessEnabled: boolean;
          accessMode: string;
        };
      };
    };

    // Concurrent enable + enable + disable must serialize cleanly without leaking a listener.
    const [r1, r2, r3] = await Promise.all([
      updateAccess({ lanAccessEnabled: true }),
      updateAccess({ lanAccessEnabled: true }),
      updateAccess({ lanAccessEnabled: false }),
    ]);
    const portAfterEnable = r1.json.fixedPort!;
    const secondaryDownAfterConcurrentDisable = await fetch(
      `http://127.0.0.1:${String(portAfterEnable)}/health`
    )
      .then(() => false)
      .catch(() => true);

    // Enable again so network-access.json persists lanAccessEnabled: true, then close.
    const reEnabled = await updateAccess({ lanAccessEnabled: true });
    await run1.close();
    servers.pop();

    // Restart with explicit host="127.0.0.1": actual socket is loopback-only, so
    // BrainAccessService MUST NOT lie or activate mDNS even though config says lanAccessEnabled: true.
    const runExplicitLoopback = await startServer({
      host: "127.0.0.1",
      port: 0,
      dataDir,
      webRoot: null,
      env,
      enableMdns: false,
    });
    servers.push(runExplicitLoopback);

    const accessRes = await fetch(
      `${runExplicitLoopback.origin}/api/rpc/network/getAccess`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ json: {} }),
      }
    );
    const accessBody = (await accessRes.json()) as {
      json: {
        accessMode: string;
        hasExternalReachableEndpoint: boolean;
        mdnsActive: boolean;
        endpoints: readonly {
          kind: string;
          reachable: boolean;
          unavailableReason?: string;
        }[];
      };
    };
    const nonLoopbackReachable = accessBody.json.endpoints.some(
      (ep) => ep.kind !== "loopback" && ep.reachable
    );

    expect({
      r1PortMatchesR2: r1.json.fixedPort === r2.json.fixedPort,
      finalConcurrentLan: r3.json.lanAccessEnabled,
      secondaryDownAfterConcurrentDisable,
      reEnabledLan: reEnabled.json.lanAccessEnabled,
      explicitLoopbackMode: accessBody.json.accessMode,
      explicitLoopbackHasExternal: accessBody.json.hasExternalReachableEndpoint,
      explicitLoopbackMdnsActive: accessBody.json.mdnsActive,
      nonLoopbackReachable,
    }).toStrictEqual({
      r1PortMatchesR2: true,
      finalConcurrentLan: false,
      secondaryDownAfterConcurrentDisable: true,
      reEnabledLan: true,
      explicitLoopbackMode: "loopback_only",
      explicitLoopbackHasExternal: false,
      explicitLoopbackMdnsActive: false,
      nonLoopbackReachable: false,
    });
  });

  test("fails over automatically to secondary endpoint across both in-process and standalone multi-process Worker", async () => {
    const bundleExists = existsSync(WORKER_BUNDLE);
    const ts = await createTestServer("aify-multi-route-failover-");
    testServers.push(ts);
    const app = createApp({ runtime: ts.runtime, webRoot: null });

    const startListener = async (): Promise<{
      readonly origin: string;
      close(): Promise<void>;
    }> => {
      const httpServer = await new Promise<ServerType>((resolve, reject) => {
        const created = serve(
          { fetch: app.fetch, hostname: "127.0.0.1", port: 0 },
          () => resolve(created)
        );
        created.once("error", reject);
      });
      const closeWs = attachWebSocket(httpServer as unknown as Server, {
        runtime: ts.runtime,
      });
      const addr = httpServer.address();
      if (addr === null || typeof addr === "string") {
        throw new Error("Expected TCP address");
      }
      return {
        origin: `http://127.0.0.1:${String(addr.port)}`,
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
        },
      };
    };

    const primaryListener = await startListener();
    const secondaryListener = await startListener();

    try {
      const identity = await ts.runtime.brainAccess.getIdentity();

      // Part A: In-process Worker with [lan: primary, public: secondary] + live endpoint push.
      const mintedA = await ts.client.computer.createPairingCode({
        name: "Failover Box A",
      });
      const cfgDirA = makeTempDir("aify-worker-cfg-a-");
      const pairedA = await pairWorker({
        brainUrl: primaryListener.origin,
        pairingCode: mintedA.code,
        name: "Failover Box A",
        configDir: cfgDirA,
      });

      const selectedRoutes: string[] = [];
      const workerA = connectWorker({
        brainId: identity.brainId,
        brainPublicKey: identity.ed25519.publicKey,
        computerId: pairedA.computerId,
        name: pairedA.name,
        token: pairedA.token,
        configDir: cfgDirA,
        initialRetryMs: 50,
        endpoints: [
          { kind: "lan", url: primaryListener.origin, priority: 10 },
          { kind: "public", url: secondaryListener.origin, priority: 30 },
        ],
        onRouteSelected: (route) => {
          selectedRoutes.push(route.url);
        },
      });
      workers.push(workerA);

      await waitFor(
        () =>
          ts.runtime.computerHub.hasConnection(pairedA.computerId)
            ? true
            : undefined,
        "workerA online on primary"
      );

      // Push a new custom public origin via brainAccess -> Worker receives update and persists to config.json.
      await ts.client.network.updateAccess({
        customPublicOrigin: secondaryListener.origin,
      });
      await waitFor(async () => {
        const persistedCfg = await readWorkerConfig(cfgDirA);
        return persistedCfg?.endpoints.some(
          (ep) => ep.url === secondaryListener.origin
        )
          ? persistedCfg
          : undefined;
      }, "workerA persisted pushed endpoint");

      // Part B: Real standalone multi-process `worker.mjs` OS process without `--config-dir`
      // (using AIFY_WORKER_CONFIG_DIR). Reset customPublicOrigin first so the child starts
      // knowing ONLY primaryListener and must persist + fail over via live endpoint push.
      await ts.client.network.updateAccess({ customPublicOrigin: null });
      const mintedB = await ts.client.computer.createPairingCode({
        name: "Failover Child Process",
      });
      const cfgDirB = makeTempDir("aify-worker-cfg-b-");
      const pairedB = await pairWorker({
        brainUrl: primaryListener.origin,
        pairingCode: mintedB.code,
        name: "Failover Child Process",
        configDir: cfgDirB,
      });

      // Launch without `--config-dir` (using AIFY_WORKER_CONFIG_DIR) to verify default CLI endpoint persistence.
      const childLogs: string[] = [];
      const child = spawn(
        process.execPath,
        [WORKER_BUNDLE, "worker", "start"],
        {
          env: { ...process.env, AIFY_WORKER_CONFIG_DIR: cfgDirB },
          stdio: ["ignore", "pipe", "pipe"],
        }
      );
      children.push(child);
      child.stdout?.on("data", (chunk: Buffer) => {
        childLogs.push(chunk.toString("utf-8"));
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        childLogs.push(chunk.toString("utf-8"));
      });

      await waitFor(
        () =>
          childLogs
            .join("")
            .includes(`[worker] connected to ${primaryListener.origin}`) &&
          ts.runtime.computerHub.hasConnection(pairedB.computerId)
            ? true
            : undefined,
        `child process connected to primary (${childLogs.join("")})`
      );

      // Push secondaryListener while default CLI child is connected and assert it writes to config.json.
      await ts.client.network.updateAccess({
        customPublicOrigin: secondaryListener.origin,
      });
      await waitFor(async () => {
        const persistedChild = await readWorkerConfig(cfgDirB);
        return persistedChild?.endpoints.some(
          (ep) => ep.url === secondaryListener.origin
        )
          ? persistedChild
          : undefined;
      }, "default CLI worker persisted pushed endpoint without --config-dir");

      // Kill the primary listener -> both in-process and standalone OS process fail over to secondary.
      await primaryListener.close();

      await waitFor(
        () =>
          workerA.activeUrl === secondaryListener.origin &&
          ts.runtime.computerHub.hasConnection(pairedA.computerId)
            ? true
            : undefined,
        "workerA failed over to secondary"
      );

      await waitFor(
        () =>
          childLogs
            .join("")
            .includes(`[worker] connected to ${secondaryListener.origin}`) &&
          ts.runtime.computerHub.hasConnection(pairedB.computerId)
            ? true
            : undefined,
        `child process failed over to secondary (${childLogs.join("")})`
      );

      const remoteDir = makeTempDir("aify-failover-ws-");
      const validated = await ts.runtime.computerService.validateDir(
        pairedB.computerId,
        remoteDir
      );
      const savedJson = JSON.parse(
        readFileSync(path.join(cfgDirB, "config.json"), "utf-8")
      ) as { version: number; brainId: string };

      expect({
        bundleExists,
        pairedVersion: pairedA.version,
        pairedBrainId: pairedA.brainId,
        firstSelectedRoute: selectedRoutes[0],
        activeRouteAfterFailover: workerA.activeUrl,
        validatedDir: validated.length > 0,
        savedVersion: savedJson.version,
        savedBrainId: savedJson.brainId,
      }).toStrictEqual({
        bundleExists: true,
        pairedVersion: 2,
        pairedBrainId: identity.brainId,
        firstSelectedRoute: primaryListener.origin,
        activeRouteAfterFailover: secondaryListener.origin,
        validatedDir: true,
        savedVersion: 2,
        savedBrainId: identity.brainId,
      });
    } finally {
      await primaryListener.close().catch(() => undefined);
      await secondaryListener.close().catch(() => undefined);
    }
  });
});
