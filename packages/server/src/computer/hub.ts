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
  WorkerClient,
  WorkerHelloResult,
  WorkerTransport,
} from "@workspace/worker";

import type { ComputerRepository } from "../routers/computer/computer.repository";
import type { RemoteComputerClient } from "../routers/computer/computer.service";

const DEFAULT_PING_INTERVAL_MS = 20_000;

interface ActiveWorkerEntry {
  readonly computerId: string;
  readonly client: WorkerClient;
  readonly remote: RemoteComputerClient;
  hello?: WorkerHelloResult;
  heartbeat?: ReturnType<typeof setInterval>;
}

export interface ComputerHubOptions {
  readonly computers: ComputerRepository;
  /** Interval between `worker.ping` heartbeats in milliseconds; 0 disables heartbeats. */
  readonly pingIntervalMs?: number;
  /** Optional callback invoked when a Computer's connection closes (for sandbox cache eviction). */
  readonly onComputerDisconnected?: (computerId: string) => void;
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

/** Create the Brain-side hub managing live Remote Computer Worker transports. */
export function createComputerHub(options: ComputerHubOptions) {
  const active = new Map<string, ActiveWorkerEntry>();
  const pingIntervalMs = options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS;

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
    const previous = active.get(computerId);
    if (previous !== undefined) {
      active.delete(computerId);
      stopEntry(previous, 1000, "replaced by newer worker connection");
    }

    const client = createWorkerClient(transport);
    const remote: RemoteComputerClient = {
      computerId,
      validateDir: (path) => client.validateDir(path),
      resolveAdapter: (tier, image) => client.resolveAdapter(tier, image),
    };
    const entry: ActiveWorkerEntry = { computerId, client, remote };

    let versionMismatched = false;

    client.onClose(() => {
      if (entry.heartbeat !== undefined) {
        clearInterval(entry.heartbeat);
        entry.heartbeat = undefined;
      }
      if (active.get(computerId) === entry) {
        active.delete(computerId);
        options.onComputerDisconnected?.(computerId);
        if (!versionMismatched) {
          void options.computers
            .updateRow(computerId, { status: "offline" })
            .catch((error: unknown) => {
              logger.warn(
                `[computer-hub] failed to mark computer "${computerId}" offline`,
                error
              );
            });
        }
      }
    });

    active.set(computerId, entry);

    let hello: WorkerHelloResult;
    try {
      hello = await client.hello();
    } catch (error) {
      if (active.get(computerId) === entry) {
        active.delete(computerId);
      }
      stopEntry(entry, 1011, "worker handshake failed");
      return {
        ok: false,
        reason:
          error instanceof Error ? error.message : "Worker handshake failed.",
      };
    }

    // Abort if superseded or closed while handshake was in flight.
    if (active.get(computerId) !== entry || client.isClosed) {
      return {
        ok: false,
        reason: "Worker connection closed during handshake.",
      };
    }

    const now = new Date();
    if (hello.protocolVersion !== WORKER_PROTOCOL_VERSION) {
      versionMismatched = true;
      active.delete(computerId);
      await options.computers.updateRow(computerId, {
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
        `protocol version ${String(hello.protocolVersion)} does not match Brain protocol ${String(WORKER_PROTOCOL_VERSION)}`
      );
      return {
        ok: false,
        reason: `Protocol version mismatch: worker=${String(hello.protocolVersion)}, brain=${String(WORKER_PROTOCOL_VERSION)}.`,
      };
    }

    entry.hello = hello;
    await options.computers.updateRow(computerId, {
      status: "online",
      os: hello.os,
      arch: hello.arch,
      shells: [...hello.shells],
      supportedIsolationTiers: [...hello.supportedIsolationTiers],
      protocolVersion: hello.protocolVersion,
      lastSeenAt: now,
    });

    if (pingIntervalMs > 0 && active.get(computerId) === entry) {
      entry.heartbeat = setInterval(() => {
        if (active.get(computerId) !== entry || client.isClosed) {
          return;
        }
        void client
          .ping()
          .then(async () => {
            if (active.get(computerId) === entry) {
              await options.computers.updateRow(computerId, {
                lastSeenAt: new Date(),
              });
            }
          })
          .catch(() => {
            // Transport close handler will mark the Computer offline.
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
    reason = "disconnected by brain"
  ): void => {
    const entry = active.get(computerId);
    if (entry === undefined) {
      return;
    }
    active.delete(computerId);
    options.onComputerDisconnected?.(computerId);
    stopEntry(entry, code, reason);
  };

  /** Close all live Remote Computer connections during server shutdown. */
  const closeAll = (): void => {
    const entries = [...active.values()];
    active.clear();
    for (const entry of entries) {
      stopEntry(entry, 1001, "brain shutting down");
    }
  };

  return {
    acceptWorkerConnection,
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
