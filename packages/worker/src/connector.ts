/**
 * Reverse WebSocket pairing and persistent Worker connection loop.
 */
import type { WorkerConfig } from "./config";
import { writeWorkerConfig } from "./config";
import {
  WORKER_WS_CLOSE_REVOKED,
  WORKER_WS_CLOSE_VERSION_MISMATCH,
} from "./protocol";
import { createWebSocketTransport } from "./transport";
import type { WebSocketLike } from "./transport";
import { createWorkerCore, probeWorkerCapabilities } from "./worker-core";
import type { WorkerCoreOptions } from "./worker-core";

/** Reverse WebSocket endpoint path exposed by the Brain server. */
export const WORKER_WEBSOCKET_PATH = "/api/worker-ws";

/** Public HTTP endpoint path on the Brain that exchanges a Pairing Code for a Computer Token. */
export const WORKER_PAIR_PATH = "/api/worker/pair";

/** Normalize a Brain HTTP(S) origin string without trailing slashes. */
export function normalizeBrainUrl(raw: string): string {
  const parsed = new URL(raw.trim());
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Unsupported Brain URL protocol "${parsed.protocol}". Use http:// or https://.`
    );
  }
  return parsed.origin;
}

/** Derive the Brain Reverse WebSocket URL from its HTTP(S) origin. */
export function toWorkerWsUrl(brainUrl: string): string {
  const parsed = new URL(normalizeBrainUrl(brainUrl));
  parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  parsed.pathname = WORKER_WEBSOCKET_PATH;
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

export interface PairWorkerOptions {
  readonly brainUrl: string;
  readonly pairingCode: string;
  readonly name?: string;
  /** Config directory override; pass `null` to skip writing `config.json`. */
  readonly configDir?: string | null;
  readonly fetchImpl?: typeof fetch;
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * Exchange a single-use Pairing Code with the Brain for a permanent Computer Token.
 */
export async function pairWorker(
  options: PairWorkerOptions
): Promise<WorkerConfig> {
  const origin = normalizeBrainUrl(options.brainUrl);
  const fetchFn = options.fetchImpl ?? fetch;
  const caps = await probeWorkerCapabilities();
  const displayName = options.name?.trim() || caps.hostname;

  const response = await fetchFn(`${origin}${WORKER_PAIR_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code: options.pairingCode.trim(),
      name: displayName,
      os: caps.os,
      arch: caps.arch,
      shells: [...caps.shells],
      supportedIsolationTiers: [...caps.supportedIsolationTiers],
      protocolVersion: caps.protocolVersion,
    }),
  });

  if (!response.ok) {
    let detail = response.statusText;
    try {
      const body = (await response.json()) as {
        error?: string;
        message?: string;
      };
      detail = body.message ?? body.error ?? detail;
    } catch {
      // Fall back to HTTP status text when body is not JSON.
    }
    throw new Error(`Pairing failed (${String(response.status)}): ${detail}`);
  }

  const data = (await response.json()) as {
    computerId?: string;
    token?: string;
    name?: string;
  };
  if (
    typeof data.computerId !== "string" ||
    typeof data.token !== "string" ||
    typeof data.name !== "string"
  ) {
    throw new TypeError("Brain returned an invalid pairing response.");
  }

  const config: WorkerConfig = {
    brainUrl: origin,
    computerId: data.computerId,
    token: data.token,
    name: data.name,
  };

  if (options.configDir !== null) {
    await writeWorkerConfig(config, options.configDir, options.env);
  }

  return config;
}

export interface ConnectWorkerOptions {
  readonly brainUrl: string;
  readonly token: string;
  readonly workerOptions?: WorkerCoreOptions;
  readonly signal?: AbortSignal;
  readonly initialRetryMs?: number;
  readonly maxRetryMs?: number;
  readonly onConnected?: () => void;
  readonly onDisconnected?: (info: {
    readonly code: number;
    readonly reason: string;
  }) => void;
  readonly onRevoked?: () => void;
  readonly onVersionMismatch?: (reason: string) => void;
}

export interface ConnectedWorkerHandle {
  /** Stop the Worker loop and close any open socket cleanly. */
  stop(): Promise<void>;
  /** Resolves once the Worker connection loop has terminated permanently. */
  readonly done: Promise<void>;
}

function waitDelay(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) {
    return Promise.resolve(false);
  }
  const { promise, resolve } = Promise.withResolvers<boolean>();
  let settled = false;
  const settle = (value: boolean): void => {
    if (settled) {
      return;
    }
    settled = true;
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    resolve(value);
  };
  const onAbort = (): void => {
    settle(false);
  };
  const timer = setTimeout(() => {
    settle(true);
  }, ms);
  signal.addEventListener("abort", onAbort, { once: true });
  return promise;
}

/**
 * Maintain an outbound Reverse WebSocket connection to the Brain and serve
 * `WorkerCore` requests over it, reconnecting automatically on transient drops.
 */
export function connectWorker(
  options: ConnectWorkerOptions
): ConnectedWorkerHandle {
  const wsUrl = toWorkerWsUrl(options.brainUrl);
  const initialRetryMs = options.initialRetryMs ?? 500;
  const maxRetryMs = options.maxRetryMs ?? 15_000;
  const internalAbort = new AbortController();
  let activeSocket: WebSocket | undefined;

  const abortFromCaller = (): void => {
    internalAbort.abort();
    try {
      activeSocket?.close(1000, "worker stopping");
    } catch {
      // Ignore close errors on shutdown.
    }
  };

  if (options.signal?.aborted) {
    internalAbort.abort();
  } else {
    options.signal?.addEventListener("abort", abortFromCaller, { once: true });
  }

  const runOnce = async (): Promise<{
    readonly code: number;
    readonly reason: string;
    readonly opened: boolean;
  }> =>
    await new Promise((resolve) => {
      let opened = false;
      let settled = false;
      let coreClose: (() => Promise<void>) | undefined;

      const ws = new WebSocket(wsUrl, ["bearer", options.token]);
      ws.binaryType = "arraybuffer";
      activeSocket = ws;

      const finish = (code: number, reason: string): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (activeSocket === ws) {
          activeSocket = undefined;
        }
        const finalize = (): void => {
          resolve({ code, reason, opened });
        };
        if (coreClose !== undefined) {
          void coreClose().finally(finalize);
        } else {
          finalize();
        }
      };

      ws.addEventListener("open", () => {
        opened = true;
        const transport = createWebSocketTransport(
          ws as unknown as WebSocketLike
        );
        const core = createWorkerCore(transport, options.workerOptions);
        coreClose = () => core.close();
        options.onConnected?.();
      });

      ws.addEventListener("close", (event) => {
        finish(event.code, event.reason);
      });

      ws.addEventListener("error", () => {
        // Close event follows error; guard in case close does not fire.
        if (ws.readyState === WebSocket.CLOSED) {
          finish(1006, "connection error");
        }
      });
    });

  const done = (async (): Promise<void> => {
    let retryMs = initialRetryMs;
    try {
      while (!internalAbort.signal.aborted) {
        const result = await runOnce();
        if (internalAbort.signal.aborted) {
          break;
        }
        options.onDisconnected?.({
          code: result.code,
          reason: result.reason,
        });

        if (result.code === WORKER_WS_CLOSE_REVOKED) {
          options.onRevoked?.();
          break;
        }
        if (result.code === WORKER_WS_CLOSE_VERSION_MISMATCH) {
          options.onVersionMismatch?.(result.reason);
          break;
        }

        if (result.opened) {
          retryMs = initialRetryMs;
        }
        const shouldContinue = await waitDelay(retryMs, internalAbort.signal);
        if (!shouldContinue) {
          break;
        }
        retryMs = Math.min(maxRetryMs, retryMs * 2);
      }
    } finally {
      options.signal?.removeEventListener("abort", abortFromCaller);
    }
  })();

  return {
    done,
    async stop(): Promise<void> {
      abortFromCaller();
      await done;
    },
  };
}
