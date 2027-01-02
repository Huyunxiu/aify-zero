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
import { createWorkerRuntime, probeWorkerCapabilities } from "./worker-core";
import type { WorkerCoreOptions, WorkerRuntime } from "./worker-core";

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
  /** Shared runtime holding in-flight commands across transient disconnects. */
  readonly runtime: WorkerRuntime;
  /** Stop the Worker loop immediately and close any open socket cleanly. */
  stop(): Promise<void>;
  /** Wait for all in-flight commands to finish, then stop cleanly (used by watchdog updates). */
  drainAndStop(timeoutMs?: number): Promise<boolean>;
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
 * `WorkerRuntime` requests over it, keeping in-flight commands alive across
 * transient drops so reconnections resume via `exec.resume`.
 */
export function connectWorker(
  options: ConnectWorkerOptions
): ConnectedWorkerHandle {
  const wsUrl = toWorkerWsUrl(options.brainUrl);
  const initialRetryMs = options.initialRetryMs ?? 500;
  const maxRetryMs = options.maxRetryMs ?? 15_000;
  const internalAbort = new AbortController();
  const ownsRuntime = options.workerOptions?.runtime === undefined;
  const runtime =
    options.workerOptions?.runtime ??
    createWorkerRuntime(options.workerOptions);
  let activeSocket: WebSocket | undefined;

  const abortFromCaller = (reason = "worker stopping"): void => {
    internalAbort.abort();
    try {
      activeSocket?.close(1000, reason);
    } catch {
      // Ignore close errors on shutdown.
    }
  };

  const onCallerAbort = (): void => {
    abortFromCaller("worker stopping");
  };

  if (options.signal?.aborted) {
    internalAbort.abort();
  } else {
    options.signal?.addEventListener("abort", onCallerAbort, { once: true });
  }

  const runOnce = async (): Promise<{
    readonly code: number;
    readonly reason: string;
    readonly opened: boolean;
  }> =>
    await new Promise((resolve) => {
      let opened = false;
      let settled = false;
      let detachConnection: (() => Promise<void>) | undefined;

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
        if (detachConnection !== undefined) {
          void detachConnection().finally(finalize);
        } else {
          finalize();
        }
      };

      ws.addEventListener("open", () => {
        opened = true;
        const transport = createWebSocketTransport(
          ws as unknown as WebSocketLike
        );
        const conn = runtime.attach(transport);
        detachConnection = () => conn.close();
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
      options.signal?.removeEventListener("abort", onCallerAbort);
      if (ownsRuntime) {
        await runtime.shutdown();
      }
    }
  })();

  return {
    runtime,
    done,
    async stop(): Promise<void> {
      abortFromCaller("worker stopping");
      await done;
    },
    async drainAndStop(timeoutMs = 0): Promise<boolean> {
      runtime.beginDrain();
      const drained = await runtime.waitForIdle(timeoutMs);
      abortFromCaller("updating worker bundle");
      await done;
      return drained;
    },
  };
}
