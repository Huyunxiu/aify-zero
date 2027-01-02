/**
 * Brain-side registry of live Remote Computer Worker connections.
 *
 * Tracks authenticated Reverse WebSocket (and future SSH) Worker transports,
 * negotiates `worker.hello` protocol versions, runs periodic `worker.ping`
 * heartbeats, and exposes `RemoteComputerClient` to `SandboxRegistry` and
 * `ComputerService`.
 */
import { logger } from "@workspace/shared/logger";
import {
  createWorkerClient,
  WORKER_PROTOCOL_VERSION,
  WORKER_WS_CLOSE_VERSION_MISMATCH,
} from "@workspace/worker";
import type {
  WorkerBrainEndpointsPayload,
  WorkerClient,
  WorkerHelloResult,
  WorkerTransport,
} from "@workspace/worker";

import type { ComputerRepository } from "../routers/computer/computer.repository";
import type { RemoteComputerClient } from "../routers/computer/computer.service";

const DEFAULT_PING_INTERVAL_MS = 20_000;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000;
const DEFAULT_PING_TIMEOUT_MS = 10_000;
const DEFAULT_ENDPOINTS_PUSH_TIMEOUT_MS = 5000;

interface ActiveWorkerEntry {
  readonly computerId: string;
  readonly generation: number;
  readonly client: WorkerClient;
  readonly remote: RemoteComputerClient;
  disconnectedNotified: boolean;
  hello?: WorkerHelloResult;
  heartbeat?: ReturnType<typeof setInterval>;
}

export interface ComputerHubOptions {
  readonly computers: ComputerRepository;
  /** Interval between `worker.ping` heartbeats in milliseconds; 0 disables heartbeats. */
  readonly pingIntervalMs?: number;
  /** Timeout for `worker.hello` handshake in milliseconds; 0 disables timeout. */
  readonly handshakeTimeoutMs?: number;
  /** Timeout for each `worker.ping` heartbeat in milliseconds; 0 disables timeout. */
  readonly pingTimeoutMs?: number;
  /** Optional callback invoked when a Computer's connection closes or is replaced (for sandbox cache eviction). */
  readonly onComputerDisconnected?: (computerId: string) => void;
  /** Optional provider returning Brain identity and candidate endpoints delivered during `worker.hello`. */
  readonly getBrainEndpointsPayload?: () => Promise<WorkerBrainEndpointsPayload>;
}

function stopEntry(
  entry: ActiveWorkerEntry,
  code?: number,
  reason?: string
): void {
  if (entry.heartbeat !== undefined) {
    clearInterval(entry.heartbeat);
    entry.heartbeat = undefined;
  }
  entry.client.close(code, reason);
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string
): Promise<T> {
  if (timeoutMs <= 0) {
    return await promise;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
        timer.unref();
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/** Create the Brain-side hub managing live Remote Computer Worker transports. */
export function createComputerHub(options: ComputerHubOptions) {
  const active = new Map<string, ActiveWorkerEntry>();
  const generations = new Map<string, number>();
  const statusQueues = new Map<string, Promise<void>>();
  const pingIntervalMs = options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS;
  const handshakeTimeoutMs =
    options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
  const pingTimeoutMs = options.pingTimeoutMs ?? DEFAULT_PING_TIMEOUT_MS;

  const bumpGeneration = (computerId: string): number => {
    const next = (generations.get(computerId) ?? 0) + 1;
    generations.set(computerId, next);
    return next;
  };

  const notifyDisconnected = (entry: ActiveWorkerEntry): void => {
    if (entry.disconnectedNotified) {
      return;
    }
    entry.disconnectedNotified = true;
    options.onComputerDisconnected?.(entry.computerId);
  };

  /**
   * Serialize per-Computer status writes and drop stale writes whose generation
   * was superseded by a newer connection or explicit disconnect.
   */
  const enqueueStatusWrite = (
    computerId: string,
    expectedGeneration: number,
    patch: Parameters<ComputerRepository["updateRow"]>[1]
  ): Promise<boolean> => {
    const previous = statusQueues.get(computerId) ?? Promise.resolve();
    const run = previous.then(async () => {
      if (generations.get(computerId) !== expectedGeneration) {
        return false;
      }
      await options.computers.updateRow(computerId, patch);
      return true;
    });
    const tail = run.then(
      () => undefined,
      () => undefined
    );
    statusQueues.set(computerId, tail);
    void tail.finally(() => {
      if (statusQueues.get(computerId) === tail) {
        statusQueues.delete(computerId);
      }
    });
    return run;
  };

  /**
   * Attach an authenticated Worker transport, perform `worker.hello` version
   * negotiation, and transition the Computer row to `online` or `version_mismatch`.
   */
  const acceptWorkerConnection = async (
    computerId: string,
    transport: WorkerTransport
  ): Promise<
    | { readonly ok: true; readonly hello: WorkerHelloResult }
    | { readonly ok: false; readonly reason: string }
  > => {
    const generation = bumpGeneration(computerId);
    const previous = active.get(computerId);
    if (previous !== undefined) {
      active.delete(computerId);
      notifyDisconnected(previous);
      stopEntry(previous, 1000, "replaced by newer worker connection");
    }

    const client = createWorkerClient(transport);
    const remote: RemoteComputerClient = {
      computerId,
      validateDir: (path) => client.validateDir(path),
      resolveAdapter: (tier, image) => client.resolveAdapter(tier, image),
    };
    const entry: ActiveWorkerEntry = {
      computerId,
      generation,
      client,
      remote,
      disconnectedNotified: false,
    };

    let versionMismatched = false;

    client.onClose(() => {
      if (entry.heartbeat !== undefined) {
        clearInterval(entry.heartbeat);
        entry.heartbeat = undefined;
      }
      if (active.get(computerId) === entry) {
        active.delete(computerId);
        notifyDisconnected(entry);
      }
      if (!versionMismatched && generations.get(computerId) === generation) {
        void enqueueStatusWrite(computerId, generation, {
          status: "offline",
        }).catch((error: unknown) => {
          logger.warn(
            `[computer-hub] failed to mark computer "${computerId}" offline`,
            error
          );
        });
      }
    });

    active.set(computerId, entry);

    let hello: WorkerHelloResult;
    try {
      const helloPayload =
        options.getBrainEndpointsPayload === undefined
          ? undefined
          : await options.getBrainEndpointsPayload().catch(() => undefined);
      hello = await withTimeout(
        client.hello(helloPayload),
        handshakeTimeoutMs,
        "Worker handshake timed out."
      );
    } catch (error) {
      if (active.get(computerId) === entry) {
        active.delete(computerId);
        notifyDisconnected(entry);
      }
      stopEntry(entry, 1011, "worker handshake failed");
      if (generations.get(computerId) === generation) {
        await enqueueStatusWrite(computerId, generation, {
          status: "offline",
        }).catch((writeError: unknown) => {
          logger.warn(
            `[computer-hub] failed to mark computer "${computerId}" offline after handshake error`,
            writeError
          );
        });
      }
      return {
        ok: false,
        reason:
          error instanceof Error ? error.message : "Worker handshake failed.",
      };
    }

    // Abort if superseded, disconnected, or closed while handshake was in flight.
    if (
      active.get(computerId) !== entry ||
      client.isClosed ||
      generations.get(computerId) !== generation
    ) {
      if (active.get(computerId) === entry) {
        active.delete(computerId);
        notifyDisconnected(entry);
      }
      stopEntry(entry, 1000, "worker connection closed during handshake");
      return {
        ok: false,
        reason: "Worker connection closed during handshake.",
      };
    }

    const now = new Date();
    if (hello.protocolVersion !== WORKER_PROTOCOL_VERSION) {
      versionMismatched = true;
      active.delete(computerId);
      notifyDisconnected(entry);
      await enqueueStatusWrite(computerId, generation, {
        status: "version_mismatch",
        os: hello.os,
        arch: hello.arch,
        shells: [...hello.shells],
        supportedIsolationTiers: [...hello.supportedIsolationTiers],
        protocolVersion: hello.protocolVersion,
        lastSeenAt: now,
      });
      stopEntry(
        entry,
        WORKER_WS_CLOSE_VERSION_MISMATCH,
        `protocol version ${String(hello.protocolVersion)} does not match server protocol ${String(WORKER_PROTOCOL_VERSION)}`
      );
      return {
        ok: false,
        reason: `Protocol version mismatch: worker=${String(hello.protocolVersion)}, server=${String(WORKER_PROTOCOL_VERSION)}.`,
      };
    }

    entry.hello = hello;
    const wroteOnline = await enqueueStatusWrite(computerId, generation, {
      status: "online",
      os: hello.os,
      arch: hello.arch,
      shells: [...hello.shells],
      supportedIsolationTiers: [...hello.supportedIsolationTiers],
      protocolVersion: hello.protocolVersion,
      lastSeenAt: now,
    });

    if (
      !wroteOnline ||
      active.get(computerId) !== entry ||
      client.isClosed ||
      generations.get(computerId) !== generation
    ) {
      if (active.get(computerId) === entry) {
        active.delete(computerId);
        notifyDisconnected(entry);
      }
      stopEntry(entry, 1000, "worker connection closed during registration");
      return {
        ok: false,
        reason: "Worker connection closed during registration.",
      };
    }

    if (pingIntervalMs > 0 && active.get(computerId) === entry) {
      entry.heartbeat = setInterval(() => {
        if (
          active.get(computerId) !== entry ||
          client.isClosed ||
          generations.get(computerId) !== generation
        ) {
          return;
        }
        void withTimeout(
          client.ping(),
          pingTimeoutMs,
          "Worker heartbeat timed out."
        )
          .then(async () => {
            if (
              active.get(computerId) === entry &&
              generations.get(computerId) === generation
            ) {
              await enqueueStatusWrite(computerId, generation, {
                lastSeenAt: new Date(),
              });
            }
          })
          .catch(() => {
            if (active.get(computerId) === entry) {
              stopEntry(entry, 1011, "worker heartbeat failed");
            }
          });
      }, pingIntervalMs);
      entry.heartbeat.unref();
    }

    return { ok: true, hello };
  };

  /** Return the active `RemoteComputerClient` for one online Computer, if connected. */
  const getClient = (computerId: string): RemoteComputerClient | undefined => {
    const entry = active.get(computerId);
    if (
      entry === undefined ||
      entry.client.isClosed ||
      entry.hello === undefined
    ) {
      return undefined;
    }
    return entry.remote;
  };

  /** Disconnect a live Remote Computer immediately (for token revocation or deletion). */
  const disconnect = (
    computerId: string,
    code = 1000,
    reason = "disconnected by server"
  ): void => {
    const disconnectGen = bumpGeneration(computerId);
    const entry = active.get(computerId);
    if (entry === undefined) {
      return;
    }
    active.delete(computerId);
    notifyDisconnected(entry);
    stopEntry(entry, code, reason);
    // Queue an offline write behind any in-flight status write from the evicted
    // entry so a slow `"online"` write cannot leave a revoked Computer online.
    void enqueueStatusWrite(computerId, disconnectGen, {
      status: "offline",
    }).catch((error: unknown) => {
      logger.warn(
        `[computer-hub] failed to reconcile offline status for "${computerId}"`,
        error
      );
    });
  };

  /** Push refreshed Brain endpoints to every currently connected Remote Computer Worker. */
  const broadcastEndpoints = async (
    payload: WorkerBrainEndpointsPayload
  ): Promise<void> => {
    const entries = [...active.values()];
    await Promise.allSettled(
      entries
        .filter((entry) => !entry.client.isClosed && entry.hello !== undefined)
        .map(async (entry) => {
          await withTimeout(
            entry.client.updateEndpoints(payload),
            DEFAULT_ENDPOINTS_PUSH_TIMEOUT_MS,
            `Worker endpoint refresh timed out for "${entry.computerId}".`
          );
        })
    );
  };

  /** Close all live Remote Computer connections during server shutdown. */
  const closeAll = (): void => {
    const entries = [...active.values()];
    active.clear();
    for (const entry of entries) {
      bumpGeneration(entry.computerId);
      notifyDisconnected(entry);
      stopEntry(entry, 1001, "server shutting down");
    }
  };

  return {
    acceptWorkerConnection,
    broadcastEndpoints,
    getClient,
    disconnect,
    closeAll,
    hasConnection: (computerId: string): boolean => {
      const entry = active.get(computerId);
      return (
        entry !== undefined &&
        !entry.client.isClosed &&
        entry.hello !== undefined
      );
    },
  };
}

export type ComputerHub = ReturnType<typeof createComputerHub>;
