/**
 * Brain-side RPC client wrapping a `WorkerTransport` as a `SandboxAdapter` and
 * `RemoteComputerClient`-compatible execution seam, with disconnect-resilient
 * byte-offset `exec.resume` support.
 */
import { randomUUID } from "node:crypto";
import { posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";

import {
  SandboxExecDisconnectedError,
  SandboxOperationUnsupportedError,
  SandboxPathDeniedError,
} from "@workspace/sandbox";
import type {
  AcquireSandboxInput,
  DirEntry,
  ExecFileOptions,
  ExecOptions,
  ExecResult,
  ExistsOptions,
  FileStat,
  Sandbox,
  SandboxAdapter,
  SandboxDescription,
  SandboxGlobOptions,
  SandboxGlobResult,
  SandboxGrepOptions,
  SandboxGrepResult,
  SandboxHandle,
  SandboxPty,
  SandboxPtyOptions,
  SandboxPtySubscription,
  ValidateDirResult,
} from "@workspace/sandbox";

import {
  decodeWorkerFrame,
  encodeWorkerFrame,
  FRAME_RPC_REQ,
  FRAME_RPC_RES,
  FRAME_STREAM_DATA,
  FRAME_STREAM_END,
  WorkerProtocolVersionError,
} from "./protocol";
import type {
  ExecResumeResult,
  ExecStatusResult,
  StreamChannel,
  WorkerBrainEndpointsPayload,
  WorkerHelloResult,
  WorkerIsolationTier,
  WorkerOs,
  WorkerRpcErrorPayload,
  WorkerTransport,
  WorkerUpdateResult,
} from "./protocol";

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;
const WINDOWS_DRIVE_ABSOLUTE = /^[A-Za-z]:[\\/]/u;
const WINDOWS_UNC_ABSOLUTE = /^\\\\[^\\/]+[\\/][^\\/]+/u;

interface PendingRpc {
  readonly resolve: (value: {
    readonly result: unknown;
    readonly payload: Uint8Array;
  }) => void;
  readonly reject: (error: Error) => void;
}

interface StreamCallbacks {
  readonly onData: (
    channel: StreamChannel,
    payload: Uint8Array,
    offset?: number
  ) => void;
  readonly onEnd: (result?: unknown, error?: WorkerRpcErrorPayload) => void;
}

interface ActiveClientExec {
  readonly execId: string;
  readonly startedAt: number;
  readonly onData?: (channel: "stdout" | "stderr", chunk: Buffer) => void;
  readonly signal?: AbortSignal;
  readonly onAbort: () => void;
  readonly resolve: (result: ExecResult) => void;
  readonly reject: (error: Error) => void;
  startedOnWorker: boolean;
  receivedBytes: number;
  settled: boolean;
  waitingForReconnect: boolean;
  disconnectDeadline?: number;
  graceTimer?: ReturnType<typeof setTimeout>;
}

function deserializeError(payload?: WorkerRpcErrorPayload): Error {
  if (payload === undefined) {
    return new Error("Worker request failed.");
  }
  if (
    payload.name === "SandboxPathDeniedError" &&
    payload.operation !== undefined &&
    payload.path !== undefined
  ) {
    return new SandboxPathDeniedError({
      operation: payload.operation,
      path: payload.path,
      roots: payload.roots ?? [],
    });
  }
  if (
    payload.name === "SandboxOperationUnsupportedError" &&
    payload.operation !== undefined &&
    payload.backend !== undefined
  ) {
    return new SandboxOperationUnsupportedError({
      operation: payload.operation,
      backend: payload.backend,
      options: payload.options ?? [],
    });
  }
  const error = new Error(payload.message) as NodeJS.ErrnoException;
  if (payload.name !== undefined) {
    error.name = payload.name;
  }
  if (payload.code !== undefined) {
    error.code = payload.code;
  }
  return error;
}

const noop = (): void => undefined;

function deliverExecData(
  exec: ActiveClientExec,
  channel: StreamChannel,
  payload: Uint8Array,
  offset?: number
): boolean {
  if (exec.settled || (channel !== "stdout" && channel !== "stderr")) {
    return true;
  }
  exec.startedOnWorker = true;
  if (offset === undefined) {
    exec.receivedBytes += payload.byteLength;
    if (payload.byteLength > 0) {
      exec.onData?.(channel, Buffer.from(payload));
    }
    return true;
  }
  if (offset > exec.receivedBytes) {
    // Never splice retained bytes over a gap; the caller settles fail-closed.
    return false;
  }
  const chunkEnd = offset + payload.byteLength;
  if (chunkEnd <= exec.receivedBytes) {
    // Exact duplicate already delivered prior to reconnect.
    return true;
  }
  if (offset < exec.receivedBytes) {
    const sliceOffset = exec.receivedBytes - offset;
    const tail = payload.subarray(sliceOffset);
    exec.receivedBytes = chunkEnd;
    if (tail.byteLength > 0) {
      exec.onData?.(channel, Buffer.from(tail));
    }
    return true;
  }
  exec.receivedBytes = chunkEnd;
  if (payload.byteLength > 0) {
    exec.onData?.(channel, Buffer.from(payload));
  }
  return true;
}

function isUnknownSandboxHandleError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error as NodeJS.ErrnoException).code === "UNKNOWN_SANDBOX_HANDLE"
  );
}

/**
 * Perform a single standalone `worker.hello` handshake on a fresh transport
 * before attaching it to an existing `WorkerClient`.
 *
 * Preserves `WorkerProtocolVersionError` when the wire major version byte is
 * incompatible so callers can mark the Computer `version_mismatch`.
 */
export async function handshakeWorkerTransport(
  transport: WorkerTransport,
  timeoutMs = 15_000,
  params?: WorkerBrainEndpointsPayload
): Promise<WorkerHelloResult> {
  return await new Promise<WorkerHelloResult>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      offFrame();
      offClose();
    };

    const finishResolve = (hello: WorkerHelloResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(hello);
    };

    const finishReject = (error: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(error);
    };

    const offFrame = transport.onFrame((rawFrame) => {
      let decoded;
      try {
        decoded = decodeWorkerFrame(rawFrame);
      } catch (error) {
        if (error instanceof WorkerProtocolVersionError) {
          finishReject(error);
        }
        return;
      }
      if (decoded.type !== FRAME_RPC_RES || decoded.header.id !== 0) {
        return;
      }
      if (decoded.header.ok) {
        finishResolve(decoded.header.result as WorkerHelloResult);
      } else {
        finishReject(deserializeError(decoded.header.error));
      }
    });

    const offClose = transport.onClose((reason) => {
      finishReject(
        new Error(reason ?? "Worker transport closed during handshake.")
      );
    });

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        finishReject(new Error("Worker handshake timed out."));
      }, timeoutMs);
      timer.unref();
    }

    try {
      transport.send(
        encodeWorkerFrame(FRAME_RPC_REQ, {
          id: 0,
          method: "worker.hello",
          ...(params === undefined ? {} : { params }),
        })
      );
    } catch (error) {
      finishReject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/**
 * Synchronously resolve a tool path using the remote Computer's OS rules
 * without incurring a network round-trip.
 */
function resolveRemoteSandboxPath(
  filepath: string,
  context: {
    readonly cwd: string;
    readonly homeDir: string;
    readonly os: WorkerOs;
  }
): string {
  let normalized = filepath.replace(UNICODE_SPACES, " ");
  if (normalized.startsWith("@")) {
    normalized = normalized.slice(1);
  }
  if (normalized.startsWith("file://")) {
    try {
      normalized = fileURLToPath(normalized);
    } catch {
      // Fall through if the URL targets another platform syntax.
    }
  }

  const pathApi = context.os === "win32" ? win32 : posix;
  if (normalized === "~") {
    return pathApi.normalize(context.homeDir);
  }
  if (normalized.startsWith("~/") || normalized.startsWith("~\\")) {
    return pathApi.normalize(
      pathApi.join(context.homeDir, normalized.slice(2))
    );
  }

  if (context.os === "win32") {
    const isWinAbs =
      WINDOWS_DRIVE_ABSOLUTE.test(normalized) ||
      WINDOWS_UNC_ABSOLUTE.test(normalized);
    return isWinAbs
      ? win32.normalize(normalized)
      : win32.resolve(context.cwd, normalized);
  }

  return posix.isAbsolute(normalized)
    ? posix.normalize(normalized)
    : posix.resolve(context.cwd, normalized);
}

export interface WorkerClientOptions {
  /**
   * Grace window (ms) to keep in-flight commands waiting for transport
   * reconnection and `exec.resume` before settling them as disconnected.
   * Defaults to `0` (fail immediately on transport close).
   */
  readonly disconnectGraceMs?: number;
  /** Optional callback fired when a disconnected client has no remaining waiting execs or pending kills. */
  readonly onDrained?: () => void;
}

export interface WorkerClient {
  readonly isClosed: boolean;
  readonly isPermanentlyClosed: boolean;
  hasWaitingExecs(): boolean;
  hello(params?: WorkerBrainEndpointsPayload): Promise<WorkerHelloResult>;
  updateEndpoints(
    payload: WorkerBrainEndpointsPayload
  ): Promise<{ readonly ok: boolean }>;
  ping(): Promise<{ readonly ok: boolean; readonly now: number }>;
  validateDir(path: string): Promise<ValidateDirResult>;
  execStatus(execId: string): Promise<ExecStatusResult>;
  triggerUpdate(targetSha256?: string): Promise<WorkerUpdateResult>;
  resolveAdapter(
    tier: WorkerIsolationTier,
    image: string | undefined
  ): SandboxAdapter;
  /**
   * Detach and close the current transport without failing resumable execs,
   * transitioning them into grace-window reconnect state before a new transport attaches.
   */
  detachTransport(reason?: string): void;
  /** Rebind this client to a newly verified transport and resume waiting execs. */
  attachTransport(nextTransport: WorkerTransport): void;
  /** Immediately settle any waiting disconnected execs (for revocation or version mismatch). */
  failWaitingExecs(reason?: string): void;
  onClose(listener: (reason?: string) => void): () => void;
  close(code?: number, reason?: string): void;
}

/** Create a Brain-side RPC client over any `WorkerTransport`. */
export function createWorkerClient(
  initialTransport: WorkerTransport,
  options: WorkerClientOptions = {}
): WorkerClient {
  const disconnectGraceMs = Math.max(0, options.disconnectGraceMs ?? 0);
  let currentTransport = initialTransport;
  let nextRpcId = 1;
  let transportConnected = true;
  let permanentlyClosed = false;
  let closeReason = "Worker transport closed.";
  const pending = new Map<number, PendingRpc>();
  const streams = new Map<string, StreamCallbacks>();
  const activeExecs = new Map<string, ActiveClientExec>();
  const pendingKills = new Set<string>();
  const closeListeners = new Set<(reason?: string) => void>();
  let offFrame: () => void = noop;
  let offClose: () => void = noop;

  const notifyIfDrained = (): void => {
    if (
      !transportConnected &&
      activeExecs.size === 0 &&
      pendingKills.size === 0
    ) {
      options.onDrained?.();
    }
  };

  const cleanupExec = (exec: ActiveClientExec): void => {
    if (exec.graceTimer !== undefined) {
      clearTimeout(exec.graceTimer);
      exec.graceTimer = undefined;
    }
    exec.signal?.removeEventListener("abort", exec.onAbort);
    activeExecs.delete(exec.execId);
    notifyIfDrained();
  };

  const settleExecSuccess = (
    exec: ActiveClientExec,
    result: ExecResult
  ): void => {
    if (exec.settled) {
      return;
    }
    exec.settled = true;
    cleanupExec(exec);
    exec.resolve(result);
  };

  const settleExecFailure = (exec: ActiveClientExec, error: Error): void => {
    if (exec.settled) {
      return;
    }
    exec.settled = true;
    cleanupExec(exec);
    exec.reject(error);
  };

  const failAllWaitingExecs = (reason?: string): void => {
    const detail = reason ?? closeReason;
    const snapshot = [...activeExecs.values()];
    for (const exec of snapshot) {
      if (exec.startedOnWorker) {
        settleExecFailure(
          exec,
          new SandboxExecDisconnectedError({
            execId: exec.execId,
            graceMs: disconnectGraceMs,
            receivedBytes: exec.receivedBytes,
            reason: detail,
          })
        );
      } else {
        settleExecFailure(exec, new Error(detail));
      }
    }
    pendingKills.clear();
    notifyIfDrained();
  };

  const armExecGraceTimer = (exec: ActiveClientExec, reason: string): void => {
    if (exec.settled) {
      return;
    }
    if (exec.graceTimer !== undefined) {
      clearTimeout(exec.graceTimer);
      exec.graceTimer = undefined;
    }
    const deadline = exec.disconnectDeadline ?? Date.now() + disconnectGraceMs;
    exec.disconnectDeadline = deadline;
    const remainingMs = Math.max(0, deadline - Date.now());
    exec.graceTimer = setTimeout(() => {
      exec.graceTimer = undefined;
      if (exec.settled || !exec.waitingForReconnect) {
        return;
      }
      settleExecFailure(
        exec,
        new SandboxExecDisconnectedError({
          execId: exec.execId,
          graceMs: disconnectGraceMs,
          receivedBytes: exec.receivedBytes,
          reason,
        })
      );
    }, remainingMs);
    exec.graceTimer.unref();
  };

  const handleTransportDisconnect = (
    reason?: string,
    permanent = false,
    notifyCloseListeners = true
  ): void => {
    if (permanent) {
      permanentlyClosed = true;
    }
    const alreadyDisconnected = !transportConnected;
    transportConnected = false;
    closeReason = reason ?? "Worker transport closed.";
    const error = new Error(closeReason);

    for (const entry of pending.values()) {
      entry.reject(error);
    }
    pending.clear();

    for (const stream of streams.values()) {
      stream.onEnd(undefined, {
        message: closeReason,
        code: "WORKER_DISCONNECTED",
      });
    }
    streams.clear();

    if (permanentlyClosed || disconnectGraceMs <= 0) {
      failAllWaitingExecs(closeReason);
    } else {
      const execSnapshot = [...activeExecs.values()];
      for (const exec of execSnapshot) {
        if (exec.signal?.aborted) {
          pendingKills.add(exec.execId);
          settleExecSuccess(exec, {
            exitCode: null,
            signal: null,
            timedOut: false,
            aborted: true,
            durationMs: Math.round(performance.now() - exec.startedAt),
          });
          continue;
        }
        if (!exec.startedOnWorker) {
          settleExecFailure(exec, error);
          continue;
        }
        exec.waitingForReconnect = true;
        armExecGraceTimer(exec, closeReason);
      }
      notifyIfDrained();
    }

    if (notifyCloseListeners && (!alreadyDisconnected || permanent)) {
      const listenerSnapshot = [...closeListeners];
      for (const listener of listenerSnapshot) {
        listener(closeReason);
      }
    }
  };

  const bindTransport = (transport: WorkerTransport): void => {
    offFrame();
    offClose();
    currentTransport = transport;
    transportConnected = true;

    offFrame = transport.onFrame((rawFrame) => {
      if (currentTransport !== transport) {
        return;
      }
      let decoded;
      try {
        decoded = decodeWorkerFrame(rawFrame);
      } catch {
        return;
      }

      if (decoded.type === FRAME_RPC_RES) {
        const entry = pending.get(decoded.header.id);
        if (entry === undefined) {
          return;
        }
        pending.delete(decoded.header.id);
        if (decoded.header.ok) {
          entry.resolve({
            result: decoded.header.result,
            payload: decoded.payload,
          });
        } else {
          entry.reject(deserializeError(decoded.header.error));
        }
        return;
      }

      if (decoded.type === FRAME_STREAM_DATA) {
        const exec = activeExecs.get(decoded.header.streamId);
        if (exec !== undefined) {
          const delivered = deliverExecData(
            exec,
            decoded.header.channel,
            decoded.payload,
            decoded.header.offset
          );
          if (!delivered) {
            settleExecFailure(
              exec,
              new SandboxExecDisconnectedError({
                execId: exec.execId,
                graceMs: disconnectGraceMs,
                receivedBytes: exec.receivedBytes,
                reason: `Worker output stream jumped to byte ${String(decoded.header.offset)} after ${String(exec.receivedBytes)} received bytes.`,
              })
            );
            killExecBestEffort(exec.execId);
          }
          return;
        }
        const stream = streams.get(decoded.header.streamId);
        stream?.onData(
          decoded.header.channel,
          decoded.payload,
          decoded.header.offset
        );
        return;
      }

      if (decoded.type === FRAME_STREAM_END) {
        const exec = activeExecs.get(decoded.header.streamId);
        if (exec !== undefined) {
          if (decoded.header.error !== undefined) {
            settleExecFailure(exec, deserializeError(decoded.header.error));
          } else {
            settleExecSuccess(exec, decoded.header.result as ExecResult);
          }
          return;
        }
        const stream = streams.get(decoded.header.streamId);
        if (stream !== undefined) {
          streams.delete(decoded.header.streamId);
          stream.onEnd(decoded.header.result, decoded.header.error);
        }
      }
    });

    offClose = transport.onClose((reason) => {
      if (currentTransport !== transport) {
        return;
      }
      handleTransportDisconnect(reason, false);
    });
  };

  bindTransport(initialTransport);

  const call = (
    method: string,
    params?: unknown,
    payload?: Uint8Array,
    onSent?: () => void
  ): Promise<{ readonly result: unknown; readonly payload: Uint8Array }> => {
    if (!transportConnected || permanentlyClosed) {
      return Promise.reject(new Error(closeReason));
    }
    const id = nextRpcId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        currentTransport.send(
          encodeWorkerFrame(FRAME_RPC_REQ, { id, method, params }, payload)
        );
        onSent?.();
      } catch (error) {
        pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  };

  const killExecBestEffort = (execId: string): void => {
    if (!transportConnected || permanentlyClosed) {
      return;
    }
    void call("exec.kill", { execId }).catch(() => undefined);
  };

  const resumeOneExec = (exec: ActiveClientExec): void => {
    const resumeTransport = currentTransport;
    void call("exec.resume", {
      execId: exec.execId,
      fromByte: exec.receivedBytes,
    })
      .then(({ result }) => {
        if (
          exec.settled ||
          currentTransport !== resumeTransport ||
          !transportConnected
        ) {
          return;
        }
        const resumeResult = result as ExecResumeResult;
        if (!resumeResult.found) {
          settleExecFailure(
            exec,
            new SandboxExecDisconnectedError({
              execId: exec.execId,
              graceMs: disconnectGraceMs,
              receivedBytes: exec.receivedBytes,
              reason:
                "Worker restarted or no longer tracks this command after reconnect.",
            })
          );
          return;
        }
        const truncatedBytes = Math.max(
          0,
          resumeResult.truncatedBytes ?? 0,
          (resumeResult.oldestAvailableByte ?? 0) - exec.receivedBytes
        );
        if (truncatedBytes > 0) {
          exec.waitingForReconnect = false;
          settleExecFailure(
            exec,
            new SandboxExecDisconnectedError({
              execId: exec.execId,
              graceMs: disconnectGraceMs,
              receivedBytes: exec.receivedBytes,
              reason: `Worker output buffer truncated ${String(truncatedBytes)} byte(s) before reconnect.`,
            })
          );
          killExecBestEffort(exec.execId);
          return;
        }
        if (exec.graceTimer !== undefined) {
          clearTimeout(exec.graceTimer);
          exec.graceTimer = undefined;
        }
        exec.waitingForReconnect = false;
        exec.disconnectDeadline = undefined;
      })
      .catch((error: unknown) => {
        if (exec.settled || currentTransport !== resumeTransport) {
          return;
        }
        // If the transport dropped again mid-resume, keep waiting until the
        // original disconnect deadline rather than failing early.
        if (!transportConnected && disconnectGraceMs > 0) {
          exec.waitingForReconnect = true;
          armExecGraceTimer(
            exec,
            error instanceof Error ? error.message : closeReason
          );
          return;
        }
        settleExecFailure(
          exec,
          new SandboxExecDisconnectedError({
            execId: exec.execId,
            graceMs: disconnectGraceMs,
            receivedBytes: exec.receivedBytes,
            reason:
              error instanceof Error ? error.message : "exec.resume failed.",
          })
        );
      });
  };

  const resumeWaitingExecs = (): void => {
    if (pendingKills.size > 0) {
      const kills = [...pendingKills];
      pendingKills.clear();
      for (const execId of kills) {
        void call("exec.kill", { execId }).catch(() => undefined);
      }
    }

    const execSnapshot = [...activeExecs.values()];
    for (const exec of execSnapshot) {
      if (!exec.waitingForReconnect || exec.settled) {
        continue;
      }
      resumeOneExec(exec);
    }
  };

  const createRemoteSandbox = (meta: {
    readonly handleId: string;
    readonly description: SandboxDescription;
    readonly homeDir: string;
    readonly os: WorkerOs;
    readonly tier: WorkerIsolationTier;
    readonly image: string | undefined;
    readonly acquireInput: AcquireSandboxInput;
  }): {
    readonly sandbox: Sandbox;
    readonly getHandleId: () => string;
  } => {
    let activeHandleId = meta.handleId;
    const { description, homeDir, os, tier, image, acquireInput } = meta;

    const reacquireHandle = async (): Promise<string> => {
      const { result } = await call("sandbox.acquire", {
        tier,
        ...(image === undefined ? {} : { image }),
        input: acquireInput,
      });
      const acquired = result as { handleId: string };
      activeHandleId = acquired.handleId;
      return activeHandleId;
    };

    const callWithHandle = async (
      method: string,
      params: Record<string, unknown>,
      payload?: Uint8Array,
      callOptions?: {
        readonly onSent?: () => void;
        readonly isCanceled?: () => boolean;
      }
    ): Promise<{ readonly result: unknown; readonly payload: Uint8Array }> => {
      try {
        return await call(
          method,
          { ...params, handleId: activeHandleId },
          payload,
          callOptions?.onSent
        );
      } catch (error) {
        if (
          !isUnknownSandboxHandleError(error) ||
          callOptions?.isCanceled?.()
        ) {
          throw error;
        }
        const refreshed = await reacquireHandle();
        if (callOptions?.isCanceled?.()) {
          throw error;
        }
        return await call(
          method,
          { ...params, handleId: refreshed },
          payload,
          callOptions?.onSent
        );
      }
    };

    const runRemoteExec = async (
      params: Record<string, unknown>,
      execOptions: {
        readonly stdin?: string | Uint8Array;
        readonly signal?: AbortSignal;
        readonly onData?: (channel: "stdout" | "stderr", chunk: Buffer) => void;
      }
    ): Promise<ExecResult> => {
      if (execOptions.signal?.aborted) {
        return {
          exitCode: null,
          signal: null,
          timedOut: false,
          aborted: true,
          durationMs: 0,
        };
      }

      const execId = randomUUID();
      const startedAt = performance.now();
      const stdinBytes =
        execOptions.stdin === undefined
          ? undefined
          : typeof execOptions.stdin === "string"
            ? new TextEncoder().encode(execOptions.stdin)
            : execOptions.stdin;

      return await new Promise<ExecResult>((resolve, reject) => {
        const exec: ActiveClientExec = {
          execId,
          startedAt,
          ...(execOptions.onData === undefined
            ? {}
            : { onData: execOptions.onData }),
          ...(execOptions.signal === undefined
            ? {}
            : { signal: execOptions.signal }),
          onAbort: () => {
            if (exec.settled) {
              return;
            }
            if (transportConnected && !permanentlyClosed) {
              void call("exec.kill", { execId }).catch(() => undefined);
            } else {
              pendingKills.add(execId);
              settleExecSuccess(exec, {
                exitCode: null,
                signal: null,
                timedOut: false,
                aborted: true,
                durationMs: Math.round(performance.now() - startedAt),
              });
            }
          },
          resolve,
          reject,
          startedOnWorker: false,
          receivedBytes: 0,
          settled: false,
          waitingForReconnect: false,
        };

        activeExecs.set(execId, exec);
        execOptions.signal?.addEventListener("abort", exec.onAbort, {
          once: true,
        });

        void callWithHandle(
          "exec.start",
          {
            ...params,
            execId,
            hasStdin: stdinBytes !== undefined,
          },
          stdinBytes,
          {
            onSent: () => {
              exec.startedOnWorker = true;
            },
            isCanceled: () =>
              exec.settled ||
              exec.waitingForReconnect ||
              Boolean(exec.signal?.aborted),
          }
        )
          .then(() => {
            exec.startedOnWorker = true;
          })
          .catch((error: unknown) => {
            if (exec.settled || exec.waitingForReconnect) {
              return;
            }
            settleExecFailure(
              exec,
              error instanceof Error ? error : new Error(String(error))
            );
          });
      });
    };

    const readByteStream = async function* readByteStream(
      targetPath: string,
      streamOptions?: { readonly signal?: AbortSignal }
    ): AsyncIterable<Uint8Array> {
      if (streamOptions?.signal?.aborted) {
        return;
      }
      const streamId = randomUUID();
      const queue: Uint8Array[] = [];
      const state: { done: boolean; error: Error | undefined } = {
        done: false,
        error: undefined,
      };
      let notify: (() => void) | undefined;

      const wake = (): void => {
        const fn = notify;
        notify = undefined;
        fn?.();
      };

      const onAbort = (): void => {
        state.done = true;
        void call("stream.cancel", { streamId }).catch(() => undefined);
        wake();
      };

      streams.set(streamId, {
        onData(_channel, chunk) {
          queue.push(new Uint8Array(chunk));
          wake();
        },
        onEnd(_result, error) {
          if (error !== undefined) {
            state.error = deserializeError(error);
          }
          state.done = true;
          wake();
        },
      });

      streamOptions?.signal?.addEventListener("abort", onAbort, { once: true });

      const waitForNext = async (): Promise<void> => {
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
      };

      try {
        await callWithHandle("fs.readByteStream", {
          streamId,
          path: targetPath,
        });
        while (true) {
          while (queue.length > 0) {
            const next = queue.shift();
            if (next !== undefined) {
              yield next;
            }
          }
          const failure = state.error;
          if (failure !== undefined) {
            throw failure;
          }
          if (state.done) {
            return;
          }
          await waitForNext();
        }
      } finally {
        streamOptions?.signal?.removeEventListener("abort", onAbort);
        if (!state.done) {
          void call("stream.cancel", { streamId }).catch(() => undefined);
        }
        streams.delete(streamId);
      }
    };

    const readTextStream = async function* readTextStream(
      targetPath: string
    ): AsyncIterable<string> {
      const decoder = new TextDecoder("utf-8");
      let carry = "";
      for await (const chunk of readByteStream(targetPath)) {
        carry += decoder.decode(chunk, { stream: true });
        const lines = carry.split(/\r?\n/);
        carry = lines.pop() ?? "";
        for (const line of lines) {
          yield line;
        }
      }
      carry += decoder.decode();
      if (carry.length > 0) {
        const lines = carry.split(/\r?\n/);
        for (const line of lines) {
          yield line;
        }
      }
    };

    const sandbox: Sandbox = {
      describe(): SandboxDescription {
        return description;
      },

      async exec(
        command: string,
        execOptions: ExecOptions = {}
      ): Promise<ExecResult> {
        return await runRemoteExec(
          {
            kind: "shell",
            command,
            ...(execOptions.shell === undefined
              ? {}
              : { shell: execOptions.shell }),
            ...(execOptions.cwd === undefined ? {} : { cwd: execOptions.cwd }),
            ...(execOptions.env === undefined ? {} : { env: execOptions.env }),
            ...(execOptions.envMode === undefined
              ? {}
              : { envMode: execOptions.envMode }),
            ...(execOptions.timeoutMs === undefined
              ? {}
              : { timeoutMs: execOptions.timeoutMs }),
          },
          execOptions
        );
      },

      async execFile(
        file: string,
        args: readonly string[] = [],
        execOptions: ExecFileOptions = {}
      ): Promise<ExecResult> {
        return await runRemoteExec(
          {
            kind: "file",
            file,
            args: [...args],
            ...(execOptions.cwd === undefined ? {} : { cwd: execOptions.cwd }),
            ...(execOptions.env === undefined ? {} : { env: execOptions.env }),
            ...(execOptions.envMode === undefined
              ? {}
              : { envMode: execOptions.envMode }),
            ...(execOptions.timeoutMs === undefined
              ? {}
              : { timeoutMs: execOptions.timeoutMs }),
          },
          execOptions
        );
      },

      async readFile(targetPath: string): Promise<string> {
        const { result } = await callWithHandle("fs.readFile", {
          path: targetPath,
        });
        return (result as { content: string }).content;
      },

      async readFileBuffer(targetPath: string): Promise<Uint8Array> {
        const { payload } = await callWithHandle("fs.readFileBuffer", {
          path: targetPath,
        });
        return new Uint8Array(payload);
      },

      async writeFile(
        targetPath: string,
        content: string | Uint8Array
      ): Promise<void> {
        if (typeof content === "string") {
          await callWithHandle("fs.writeFile", {
            path: targetPath,
            text: content,
          });
          return;
        }
        await callWithHandle("fs.writeFile", { path: targetPath }, content);
      },

      async stat(targetPath: string): Promise<FileStat> {
        const { result } = await callWithHandle("fs.stat", {
          path: targetPath,
        });
        const raw = result as {
          isFile: boolean;
          isDirectory: boolean;
          isSymbolicLink?: boolean;
          size?: number;
          mtimeMs?: number;
        };
        return {
          isFile: raw.isFile,
          isDirectory: raw.isDirectory,
          ...(raw.isSymbolicLink === undefined
            ? {}
            : { isSymbolicLink: raw.isSymbolicLink }),
          ...(raw.size === undefined ? {} : { size: raw.size }),
          ...(raw.mtimeMs === undefined
            ? {}
            : { mtime: new Date(raw.mtimeMs) }),
        };
      },

      async readdir(targetPath: string): Promise<DirEntry[]> {
        const { result } = await callWithHandle("fs.readdir", {
          path: targetPath,
        });
        return (result as { entries: DirEntry[] }).entries;
      },

      async exists(
        targetPath: string,
        existsOptions?: ExistsOptions
      ): Promise<boolean> {
        const { result } = await callWithHandle("fs.exists", {
          path: targetPath,
          ...(existsOptions === undefined ? {} : { options: existsOptions }),
        });
        return (result as { exists: boolean }).exists;
      },

      async mkdir(
        targetPath: string,
        mkdirOptions?: { recursive?: boolean }
      ): Promise<void> {
        await callWithHandle("fs.mkdir", {
          path: targetPath,
          ...(mkdirOptions === undefined ? {} : { options: mkdirOptions }),
        });
      },

      async rm(
        targetPath: string,
        rmOptions?: { recursive?: boolean; force?: boolean }
      ): Promise<void> {
        await callWithHandle("fs.rm", {
          path: targetPath,
          ...(rmOptions === undefined ? {} : { options: rmOptions }),
        });
      },

      resolvePath(targetPath: string): string {
        return resolveRemoteSandboxPath(targetPath, {
          cwd: description.cwd,
          homeDir,
          os,
        });
      },

      async realpath(targetPath: string): Promise<string> {
        const { result } = await callWithHandle("fs.realpath", {
          path: targetPath,
        });
        return (result as { path: string }).path;
      },

      readByteStream,
      readTextStream,

      async readHead(targetPath: string, bytes: number): Promise<Uint8Array> {
        const { payload } = await callWithHandle("fs.readHead", {
          path: targetPath,
          bytes,
        });
        return new Uint8Array(payload);
      },

      async glob(globOptions: SandboxGlobOptions): Promise<SandboxGlobResult> {
        if (globOptions.signal?.aborted) {
          return { paths: [], aborted: true, exitCode: null };
        }
        const cancelId = randomUUID();
        const onAbort = (): void => {
          void call("stream.cancel", { streamId: cancelId }).catch(
            () => undefined
          );
        };
        globOptions.signal?.addEventListener("abort", onAbort, { once: true });
        try {
          const { result } = await callWithHandle("search.glob", {
            cancelId,
            pattern: globOptions.pattern,
            ...(globOptions.path === undefined
              ? {}
              : { path: globOptions.path }),
            ...(globOptions.limit === undefined
              ? {}
              : { limit: globOptions.limit }),
          });
          return result as SandboxGlobResult;
        } finally {
          globOptions.signal?.removeEventListener("abort", onAbort);
        }
      },

      async grep(grepOptions: SandboxGrepOptions): Promise<SandboxGrepResult> {
        if (grepOptions.signal?.aborted) {
          return { output: "", aborted: true, exitCode: null };
        }
        const cancelId = randomUUID();
        const onAbort = (): void => {
          void call("stream.cancel", { streamId: cancelId }).catch(
            () => undefined
          );
        };
        grepOptions.signal?.addEventListener("abort", onAbort, { once: true });
        try {
          const { result } = await callWithHandle("search.grep", {
            cancelId,
            pattern: grepOptions.pattern,
            ...(grepOptions.path === undefined
              ? {}
              : { path: grepOptions.path }),
            ...(grepOptions.glob === undefined
              ? {}
              : { glob: grepOptions.glob }),
            ...(grepOptions.ignoreCase === undefined
              ? {}
              : { ignoreCase: grepOptions.ignoreCase }),
            ...(grepOptions.literal === undefined
              ? {}
              : { literal: grepOptions.literal }),
            ...(grepOptions.context === undefined
              ? {}
              : { context: grepOptions.context }),
            ...(grepOptions.limit === undefined
              ? {}
              : { limit: grepOptions.limit }),
          });
          return result as SandboxGrepResult;
        } finally {
          grepOptions.signal?.removeEventListener("abort", onAbort);
        }
      },

      async openPty(ptyOptions: SandboxPtyOptions): Promise<SandboxPty> {
        const ptyId = randomUUID();
        const dataListeners = new Set<(data: Buffer) => void>();
        const exitListeners = new Set<(event: { exitCode: number }) => void>();
        const earlyChunks: Buffer[] = [];
        let exited = false;
        let finalExitCode = 0;

        streams.set(ptyId, {
          onData(_channel, chunk) {
            const buf = Buffer.from(chunk);
            if (dataListeners.size === 0) {
              earlyChunks.push(buf);
              return;
            }
            for (const listener of dataListeners) {
              listener(buf);
            }
          },
          onEnd(result) {
            if (exited) {
              return;
            }
            exited = true;
            const parsed = result as { exitCode?: number } | undefined;
            finalExitCode =
              typeof parsed?.exitCode === "number" ? parsed.exitCode : 0;
            for (const listener of exitListeners) {
              listener({ exitCode: finalExitCode });
            }
          },
        });

        let pid = 0;
        try {
          const { result } = await callWithHandle("pty.open", {
            ptyId,
            cols: ptyOptions.cols,
            rows: ptyOptions.rows,
            ...(ptyOptions.cwd === undefined ? {} : { cwd: ptyOptions.cwd }),
            ...(ptyOptions.shell === undefined
              ? {}
              : { shell: ptyOptions.shell }),
            ...(ptyOptions.args === undefined
              ? {}
              : { args: [...ptyOptions.args] }),
            ...(ptyOptions.env === undefined ? {} : { env: ptyOptions.env }),
          });
          ({ pid } = result as { pid: number });
        } catch (error) {
          streams.delete(ptyId);
          throw error;
        }

        return {
          pid,
          write(data: Uint8Array): void {
            if (!exited && transportConnected && !permanentlyClosed) {
              void call("pty.write", { ptyId }, data).catch(() => undefined);
            }
          },
          resize(cols: number, rows: number): void {
            if (!exited && transportConnected && !permanentlyClosed) {
              void call("pty.resize", { ptyId, cols, rows }).catch(
                () => undefined
              );
            }
          },
          pause(): void {
            if (!exited && transportConnected && !permanentlyClosed) {
              void call("pty.pause", { ptyId }).catch(() => undefined);
            }
          },
          resume(): void {
            if (!exited && transportConnected && !permanentlyClosed) {
              void call("pty.resume", { ptyId }).catch(() => undefined);
            }
          },
          kill(): void {
            if (!exited && transportConnected && !permanentlyClosed) {
              void call("pty.kill", { ptyId }).catch(() => undefined);
            }
          },
          onData(listener: (data: Buffer) => void): SandboxPtySubscription {
            dataListeners.add(listener);
            if (earlyChunks.length > 0) {
              const buffered = earlyChunks.splice(0);
              for (const chunk of buffered) {
                listener(chunk);
              }
            }
            return {
              dispose: () => {
                dataListeners.delete(listener);
              },
            };
          },
          onExit(
            listener: (event: { exitCode: number }) => void
          ): SandboxPtySubscription {
            if (exited) {
              queueMicrotask(() => listener({ exitCode: finalExitCode }));
              return { dispose: () => undefined };
            }
            exitListeners.add(listener);
            return {
              dispose: () => {
                exitListeners.delete(listener);
              },
            };
          },
        };
      },
    };

    return {
      sandbox,
      getHandleId: () => activeHandleId,
    };
  };

  return {
    get isClosed() {
      return !transportConnected || permanentlyClosed;
    },

    get isPermanentlyClosed() {
      return permanentlyClosed;
    },

    hasWaitingExecs(): boolean {
      return activeExecs.size > 0 || pendingKills.size > 0;
    },

    async hello(
      params?: WorkerBrainEndpointsPayload
    ): Promise<WorkerHelloResult> {
      const { result } = await call("worker.hello", params);
      return result as WorkerHelloResult;
    },

    async updateEndpoints(
      payload: WorkerBrainEndpointsPayload
    ): Promise<{ readonly ok: boolean }> {
      const { result } = await call("brain.endpointsUpdated", payload);
      return result as { ok: boolean };
    },

    async ping(): Promise<{ readonly ok: boolean; readonly now: number }> {
      const { result } = await call("worker.ping");
      return result as { ok: boolean; now: number };
    },

    async validateDir(targetPath: string): Promise<ValidateDirResult> {
      const { result } = await call("fs.validateDir", { path: targetPath });
      return result as ValidateDirResult;
    },

    async execStatus(execId: string): Promise<ExecStatusResult> {
      const { result } = await call("exec.status", { execId });
      return result as ExecStatusResult;
    },

    async triggerUpdate(targetSha256?: string): Promise<WorkerUpdateResult> {
      const { result } = await call(
        "worker.update",
        targetSha256 === undefined ? {} : { targetSha256 }
      );
      return result as WorkerUpdateResult;
    },

    resolveAdapter(
      tier: WorkerIsolationTier,
      image: string | undefined
    ): SandboxAdapter {
      return {
        name: `remote:${tier}`,
        async acquire(input: AcquireSandboxInput): Promise<SandboxHandle> {
          const { result } = await call("sandbox.acquire", {
            tier,
            ...(image === undefined ? {} : { image }),
            input,
          });
          const acquired = result as {
            handleId: string;
            description: SandboxDescription;
            homeDir: string;
            os: WorkerOs;
            physicalId?: string;
          };
          const { sandbox, getHandleId } = createRemoteSandbox({
            ...acquired,
            tier,
            image,
            acquireInput: input,
          });
          return {
            sandbox,
            ...(acquired.physicalId === undefined
              ? {}
              : { physicalId: acquired.physicalId }),
            async dispose(): Promise<void> {
              if (!transportConnected || permanentlyClosed) {
                return;
              }
              await call("sandbox.release", {
                handleId: getHandleId(),
              }).catch(() => undefined);
            },
          };
        },
        async disposePhysical(physicalId: string): Promise<void> {
          if (!transportConnected || permanentlyClosed) {
            return;
          }
          await call("sandbox.disposePhysical", {
            tier,
            ...(image === undefined ? {} : { image }),
            physicalId,
          });
        },
      };
    },

    detachTransport(reason = "Worker transport detached for reconnect."): void {
      offFrame();
      offClose();
      offFrame = noop;
      offClose = noop;
      try {
        currentTransport.close(1000, reason);
      } catch {
        // Ignore close errors on an already-dead socket.
      }
      handleTransportDisconnect(reason, false, false);
    },

    attachTransport(nextTransport: WorkerTransport): void {
      if (transportConnected && currentTransport !== nextTransport) {
        offFrame();
        offClose();
        offFrame = noop;
        offClose = noop;
        try {
          currentTransport.close(1000, "replaced by newer worker transport");
        } catch {
          // Ignore close errors on an already-dead socket.
        }
        handleTransportDisconnect(
          "replaced by newer worker transport",
          false,
          false
        );
      }
      permanentlyClosed = false;
      bindTransport(nextTransport);
      resumeWaitingExecs();
    },

    failWaitingExecs(reason?: string): void {
      failAllWaitingExecs(reason);
    },

    onClose(listener: (reason?: string) => void): () => void {
      if (!transportConnected || permanentlyClosed) {
        queueMicrotask(() => listener(closeReason));
        return () => undefined;
      }
      closeListeners.add(listener);
      return () => {
        closeListeners.delete(listener);
      };
    },

    close(code?: number, reason?: string): void {
      offFrame();
      offClose();
      currentTransport.close(code, reason);
      handleTransportDisconnect(reason, true);
    },
  };
}
