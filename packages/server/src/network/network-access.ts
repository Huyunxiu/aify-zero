/**
 * Persistent Brain network access configuration (`<dataRoot>/network-access.json`)
 * and deterministic fixed-port allocation for LAN access.
 */
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";

import {
  networkAccessConfigSchema,
  normalizeHttpOrigin,
} from "@workspace/shared/brain-access";
import type {
  BlindRelayConfig,
  NetworkAccessConfig,
} from "@workspace/shared/brain-access";
import { DEFAULT_API_PORT } from "@workspace/shared/constants";

/** Default stealth configuration: loopback-only, no LAN listening, no mDNS broadcast. */
export const DEFAULT_NETWORK_ACCESS_CONFIG: NetworkAccessConfig = {
  version: 1,
  lanAccessEnabled: false,
  fixedPort: null,
  mdnsEnabled: true,
  customPublicOrigin: null,
  relays: [],
};

export interface NetworkAccessPatch {
  readonly lanAccessEnabled?: boolean;
  readonly fixedPort?: number | null;
  readonly mdnsEnabled?: boolean;
  readonly customPublicOrigin?: string | null;
  readonly relays?: readonly BlindRelayConfig[];
}

function normalizeNetworkAccessConfig(
  raw: NetworkAccessConfig
): NetworkAccessConfig {
  const customPublicOrigin =
    raw.customPublicOrigin === null || raw.customPublicOrigin.trim() === ""
      ? null
      : normalizeHttpOrigin(raw.customPublicOrigin);
  return {
    version: 1,
    lanAccessEnabled: raw.lanAccessEnabled,
    fixedPort: raw.fixedPort,
    mdnsEnabled: raw.mdnsEnabled,
    customPublicOrigin,
    relays: raw.relays.map((relay) => ({
      id: relay.id,
      url: relay.url,
      enabled: relay.enabled,
      ...(relay.label === undefined ? {} : { label: relay.label }),
      ...(relay.authTokenEnv === undefined
        ? {}
        : { authTokenEnv: relay.authTokenEnv }),
    })),
  };
}

/** Read `<dataRoot>/network-access.json`, returning safe stealth defaults when absent. */
export async function readNetworkAccessConfig(
  filePath: string
): Promise<NetworkAccessConfig> {
  try {
    const raw = await readFile(filePath, "utf-8");
    const parsed = networkAccessConfigSchema.parse(JSON.parse(raw));
    return normalizeNetworkAccessConfig(parsed);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        ...DEFAULT_NETWORK_ACCESS_CONFIG,
        relays: [],
      };
    }
    throw error;
  }
}

/** Atomically write `<dataRoot>/network-access.json` with owner-only permissions. */
export async function writeNetworkAccessConfig(
  filePath: string,
  config: NetworkAccessConfig
): Promise<NetworkAccessConfig> {
  const validated = normalizeNetworkAccessConfig(
    networkAccessConfigSchema.parse(config)
  );
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });

  const tempPath = `${filePath}.tmp.${String(process.pid)}.${randomBytes(6).toString("hex")}`;
  const payload = `${JSON.stringify(validated, null, 2)}\n`;
  await writeFile(tempPath, payload, { encoding: "utf-8", mode: 0o600 });
  await chmod(tempPath, 0o600);
  await rename(tempPath, filePath);
  await chmod(filePath, 0o600);
  return validated;
}

/** Apply a partial update to an existing `NetworkAccessConfig` and validate it. */
export function mergeNetworkAccessConfig(
  current: NetworkAccessConfig,
  patch: NetworkAccessPatch
): NetworkAccessConfig {
  const nextCustomOrigin =
    patch.customPublicOrigin === undefined
      ? current.customPublicOrigin
      : patch.customPublicOrigin === null ||
          patch.customPublicOrigin.trim() === ""
        ? null
        : normalizeHttpOrigin(patch.customPublicOrigin);

  return normalizeNetworkAccessConfig({
    version: 1,
    lanAccessEnabled: patch.lanAccessEnabled ?? current.lanAccessEnabled,
    fixedPort:
      patch.fixedPort === undefined ? current.fixedPort : patch.fixedPort,
    mdnsEnabled: patch.mdnsEnabled ?? current.mdnsEnabled,
    customPublicOrigin: nextCustomOrigin,
    relays:
      patch.relays === undefined ? [...current.relays] : [...patch.relays],
  });
}

function tryBindTcpPort(host: string, port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE" || error.code === "EACCES") {
        resolve(false);
        return;
      }
      reject(error);
    });
    server.listen({ host, port, exclusive: true }, () => {
      server.close(() => {
        resolve(true);
      });
    });
  });
}

/**
 * Find the first free TCP port starting from `preferredPort` (defaults to 18086)
 * so LAN access locks a deterministic fixed port and falls forward on conflict.
 */
export async function findAvailableFixedPort(
  options: {
    readonly preferredPort?: number;
    readonly host?: string;
    readonly maxAttempts?: number;
    readonly probePort?: (host: string, port: number) => Promise<boolean>;
  } = {}
): Promise<number> {
  const startPort = options.preferredPort ?? DEFAULT_API_PORT;
  const host = options.host ?? "0.0.0.0";
  const maxAttempts = options.maxAttempts ?? 100;
  const probe = options.probePort ?? tryBindTcpPort;

  for (let offset = 0; offset < maxAttempts; offset++) {
    const candidate = startPort + offset;
    if (candidate > 65_535) {
      break;
    }
    if (await probe(host, candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `Could not find an available TCP port starting at ${String(startPort)} on ${host}.`
  );
}
