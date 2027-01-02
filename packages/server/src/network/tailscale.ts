/**
 * Read-only detection of already-running `tailscale serve` HTTPS proxies.
 *
 * Uses zero Tailscale SDK dependencies: runs `tailscale serve status --json`
 * with a short timeout and returns matched HTTPS origins that proxy to one of
 * the Brain's active local ports.
 */
import { execFile } from "node:child_process";

const TAILSCALE_PROBE_TIMEOUT_MS = 500;

export type TailscaleExecFn = (
  file: string,
  args: readonly string[],
  timeoutMs: number
) => Promise<string | null>;

const defaultTailscaleExec: TailscaleExecFn = (file, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(
      file,
      [...args],
      { timeout: timeoutMs, encoding: "utf-8" },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        resolve(stdout);
      }
    );
  });

function parseProxyTargetPort(proxyUrl: string): number | null {
  try {
    const parsed = new URL(proxyUrl.trim());
    const host = parsed.hostname.toLowerCase();
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") {
      return null;
    }
    if (parsed.port === "") {
      return parsed.protocol === "https:" ? 443 : 80;
    }
    const port = Number(parsed.port);
    return Number.isInteger(port) && port > 0 ? port : null;
  } catch {
    return null;
  }
}

function formatServeOrigin(hostPortKey: string): string | null {
  const trimmed = hostPortKey.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const lastColon = trimmed.lastIndexOf(":");
  if (lastColon <= 0) {
    return `https://${trimmed}`;
  }
  const host = trimmed.slice(0, lastColon);
  const portRaw = trimmed.slice(lastColon + 1);
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port <= 0) {
    return null;
  }
  return port === 443 ? `https://${host}` : `https://${host}:${String(port)}`;
}

/**
 * Parse the JSON output of `tailscale serve status --json` and return every
 * HTTPS origin whose `/` handler proxies to one of `targetPorts`.
 */
export function parseTailscaleServeStatus(
  rawJson: string,
  targetPorts: readonly number[]
): string[] {
  const portSet = new Set(
    targetPorts.filter((p) => Number.isInteger(p) && p > 0)
  );
  if (portSet.size === 0) {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }

  if (typeof parsed !== "object" || parsed === null) {
    return [];
  }

  const webMap = (parsed as { Web?: unknown }).Web;
  if (typeof webMap !== "object" || webMap === null) {
    return [];
  }

  const origins = new Set<string>();
  for (const [hostPort, config] of Object.entries(
    webMap as Record<string, unknown>
  )) {
    if (typeof config !== "object" || config === null) {
      continue;
    }
    const handlers = (config as { Handlers?: unknown }).Handlers;
    if (typeof handlers !== "object" || handlers === null) {
      continue;
    }
    const rootHandler = (handlers as Record<string, unknown>)["/"];
    if (typeof rootHandler !== "object" || rootHandler === null) {
      continue;
    }
    const proxy = (rootHandler as { Proxy?: unknown }).Proxy;
    if (typeof proxy !== "string") {
      continue;
    }
    const proxyPort = parseProxyTargetPort(proxy);
    if (proxyPort === null || !portSet.has(proxyPort)) {
      continue;
    }
    const origin = formatServeOrigin(hostPort);
    if (origin !== null) {
      origins.add(origin);
    }
  }

  return [...origins].toSorted();
}

/**
 * Probe `tailscale serve status --json` (read-only) for active HTTPS endpoints
 * forwarding to one of the Brain's local listening ports.
 */
export async function detectTailscaleServeOrigins(
  targetPorts: readonly number[],
  options: {
    readonly execFn?: TailscaleExecFn;
    readonly timeoutMs?: number;
  } = {}
): Promise<string[]> {
  if (targetPorts.length === 0) {
    return [];
  }
  const execFn = options.execFn ?? defaultTailscaleExec;
  const stdout = await execFn(
    "tailscale",
    ["serve", "status", "--json"],
    options.timeoutMs ?? TAILSCALE_PROBE_TIMEOUT_MS
  );
  if (stdout === null || stdout.trim().length === 0) {
    return [];
  }
  return parseTailscaleServeStatus(stdout, targetPorts);
}
