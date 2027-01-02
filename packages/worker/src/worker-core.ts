/**
 * Transport-agnostic Worker runtime and RPC core.
 *
 * `WorkerRuntime` owns sandboxes, resumable command executions with bounded
 * byte-offset rolling output buffers, and orphan/completed safety TTL cleanup.
 * Individual `WorkerTransport` connections attach and detach without killing
 * in-flight commands, enabling seamless `exec.resume(execId, fromByte)` across
 * transient disconnects.
 */
import { randomUUID } from "node:crypto";
import { homedir, hostname as osHostname } from "node:os";

import {
  createAppleContainerSandboxAdapter,
  createHostSandboxAdapter,
  createIsolatedSandboxAdapter,
  probeHostCapabilities,
  SandboxOperationUnsupportedError,
  SandboxPathDeniedError,
  validateLocalDir,
} from "@workspace/sandbox";
import type {
  AcquireSandboxInput,
  ExecEnvMode,
  ExecResult,
  ExistsOptions,
  SandboxAdapter,
  SandboxGlobOptions,
  SandboxGrepOptions,
  SandboxHandle,
  SandboxPty,
  SandboxPtyOptions,
  SandboxPtySpawner,
  ShellKind,
} from "@workspace/sandbox";

import { parseWorkerEndpointCandidates } from "./endpoint-router";
import { DEFAULT_EXEC_BUFFER_MAX_BYTES, ExecOutputBuffer } from "./exec-buffer";
import {
  decodeWorkerFrame,
  encodeWorkerFrame,
  FRAME_RPC_REQ,
  FRAME_RPC_RES,
  FRAME_STREAM_DATA,
  FRAME_STREAM_END,
  WORKER_PROTOCOL_VERSION,
} from "./protocol";
import type {
  ExecResumeResult,
  ExecStatusResult,
  WorkerBrainEndpointsPayload,
  WorkerHelloResult,
  WorkerIsolationTier,
  WorkerOs,
  WorkerRpcErrorPayload,
  WorkerTransport,
  WorkerUpdateResult,
} from "./protocol";
import { spawnWorkerPty } from "./pty";

const DEFAULT_WORKER_VERSION = "0.2.0";

/** Default safety TTL for a detached running command whose Brain never returns (10 min). */
export const DEFAULT_ORPHAN_EXEC_TTL_MS = 10 * 60 * 1000;

/** Default retention TTL for a finished command's rolling output buffer (2 min). */
export const DEFAULT_COMPLETED_EXEC_TTL_MS = 2 * 60 * 1000;

const BASE_WORKER_CAPABILITIES = [
  "fs",
  "search",
  "exec",
  "exec-resume",
  "pty",
  "validate-dir",
] as const;

export interface WorkerCoreOptions {
  /** Shared runtime that survives transport reconnects. */
  readonly runtime?: WorkerRuntime;
  /** Override the host PTY spawner (used by tests or embedded runtimes). */
  readonly spawnPty?: SandboxPtySpawner;
  /** Override adapter creation per Isolation Tier (used by tests). */
  readonly resolveAdapter?: (
    tier: WorkerIsolationTier,
    image?: string
  ) => SandboxAdapter;
  /** Override reported capability probe (used by deterministic tests). */
  readonly probeCapabilities?: () => Promise<WorkerHelloResult>;
  /** Override protocol version reported in `worker.hello` (used by mismatch tests). */
  readonly protocolVersion?: number;
  /** Override Worker version string reported in `worker.hello`. */
  readonly workerVersion?: string;
  /** SHA-256 digest of the running bundle reported in `worker.hello`. */
  readonly bundleSha256?: string;
  /** Report `"self-update"` capability in `worker.hello` when managed by the watchdog. */
  readonly supportsSelfUpdate?: boolean;
  /** Maximum rolling output bytes retained per command execution. */
  readonly maxExecBufferBytes?: number;
  /** Safety TTL before a detached running command is terminated as an orphan. */
  readonly orphanExecTtlMs?: number;
  /** Retention TTL for finished command output buffers before eviction. */
  readonly completedExecTtlMs?: number;
  /** Hook invoked when the Brain requests a manual self-update (`worker.update`). */
  readonly onUpdateRequested?: (params: {
    readonly targetSha256?: string;
    readonly activeExecCount: number;
  }) => Promise<WorkerUpdateResult> | WorkerUpdateResult;
  /** Callback invoked whenever the Brain delivers refreshed endpoints via `worker.hello` or `brain.endpointsUpdated`. */
  readonly onBrainEndpointsUpdated?: (
    payload: WorkerBrainEndpointsPayload
  ) => void | Promise<void>;
}

export interface WorkerCoreHandle {
  close(): Promise<void>;
}

/**
 * Persistent Worker execution state shared across transient transport drops.
 */
export interface WorkerRuntime {
  /** Number of commands currently executing on this Worker. */
  readonly activeExecCount: number;
  /** Whether permanent shutdown has been triggered. */
  readonly isShutdown: boolean;
  /** Attach one live transport; closing the transport detaches without killing in-flight execs. */
  attach(transport: WorkerTransport): WorkerCoreHandle;
  /** Reject new `exec.start` calls while waiting for active commands to drain for an update. */
  beginDrain(): void;
  /** Wait until all in-flight commands settle (returns `false` if `timeoutMs` expires). */
  waitForIdle(timeoutMs?: number): Promise<boolean>;
  /** Permanently abort all commands, kill PTYs, dispose sandboxes, and clear TTL timers. */
  shutdown(): Promise<void>;
}

interface ActiveSandboxEntry {
  readonly handle: SandboxHandle;
  readonly tier: WorkerIsolationTier;
}

interface ActivePtyEntry {
  readonly owner: WorkerTransport;
  readonly pty: SandboxPty;
  readonly disposeData: () => void;
  readonly disposeExit: () => void;
}

interface ExecSubscriber {
  readonly transport: WorkerTransport;
  seq: number;
  sentBytes: number;
}

interface TrackedExec {
  readonly execId: string;
  readonly controller: AbortController;
  readonly buffer: ExecOutputBuffer;
  readonly startedAt: number;
  state: "running" | "exited" | "error";
  endedAt?: number;
  result?: ExecResult;
  error?: WorkerRpcErrorPayload;
  subscriber?: ExecSubscriber;
  orphanTimer?: ReturnType<typeof setTimeout>;
  completedTimer?: ReturnType<typeof setTimeout>;
}

function detectWorkerOs(): WorkerOs {
  if (process.platform === "darwin") {
    return "darwin";
  }
  if (process.platform === "win32") {
    return "win32";
  }
  return "linux";
}

function readString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string");
}

function clearExecTimers(entry: TrackedExec): void {
  if (entry.orphanTimer !== undefined) {
    clearTimeout(entry.orphanTimer);
    entry.orphanTimer = undefined;
  }
  if (entry.completedTimer !== undefined) {
    clearTimeout(entry.completedTimer);
    entry.completedTimer = undefined;
  }
}

function makeCodedError(message: string, code: string): NodeJS.ErrnoException {
  const error = new Error(message) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

function parseBrainEndpointsPayload(
  params: Record<string, unknown>
): WorkerBrainEndpointsPayload | null {
  const brainId =
    typeof params.brainId === "string" && params.brainId.trim().length > 0
      ? params.brainId.trim()
      : undefined;
  const brainPublicKey =
    typeof params.brainPublicKey === "string" &&
    params.brainPublicKey.trim().length > 0
      ? params.brainPublicKey.trim()
      : undefined;

  const endpoints = Array.isArray(params.endpoints)
    ? parseWorkerEndpointCandidates(params.endpoints)
    : undefined;

  if (
    brainId === undefined &&
    brainPublicKey === undefined &&
    endpoints === undefined
  ) {
    return null;
  }

  return {
    ...(brainId === undefined ? {} : { brainId }),
    ...(brainPublicKey === undefined ? {} : { brainPublicKey }),
    ...(endpoints === undefined ? {} : { endpoints }),
  };
}

/** Probe the current host's OS, shells, and supported Isolation Tiers. */
export async function probeWorkerCapabilities(
  options: {
    readonly protocolVersion?: number;
    readonly workerVersion?: string;
    readonly bundleSha256?: string;
    readonly supportsSelfUpdate?: boolean;
  } = {}
): Promise<WorkerHelloResult> {
  const probed = await probeHostCapabilities();
  const capabilities: string[] = [...BASE_WORKER_CAPABILITIES];
  if (options.supportsSelfUpdate === true) {
    capabilities.push("self-update");
  }

  return {
    protocolVersion: options.protocolVersion ?? WORKER_PROTOCOL_VERSION,
    os: probed.os ?? detectWorkerOs(),
    arch: probed.arch,
    hostname: osHostname(),
    shells: [...probed.shells],
    supportedIsolationTiers: [...probed.supportedIsolationTiers],
    capabilities,
    workerVersion: options.workerVersion ?? DEFAULT_WORKER_VERSION,
    ...(options.bundleSha256 === undefined
      ? {}
      : { bundleSha256: options.bundleSha256 }),
  };
}

function serializeError(error: unknown): WorkerRpcErrorPayload {
  if (error instanceof SandboxPathDeniedError) {
    return {
      name: "SandboxPathDeniedError",
      code: "SANDBOX_PATH_DENIED",
      message: error.message,
      operation: error.operation,
      path: error.path,
      roots: [...error.roots],
    };
  }
  if (error instanceof SandboxOperationUnsupportedError) {
    return {
      name: "SandboxOperationUnsupportedError",
      code: "SANDBOX_OPERATION_UNSUPPORTED",
      message: error.message,
      operation: error.operation,
      backend: error.backend,
      options: [...error.options],
    };
  }
  if (error instanceof Error) {
    const withCode = error as NodeJS.ErrnoException;
    return {
      name: error.name,
      ...(typeof withCode.code === "string" ? { code: withCode.code } : {}),
      message: error.message,
    };
  }
  return {
    message: typeof error === "string" ? error : "Unknown worker error.",
  };
}

/**
 * Create a persistent `WorkerRuntime` whose sandboxes and resumable command
 * executions survive transient transport disconnects.
 */
export function createWorkerRuntime(
  options: Omit<WorkerCoreOptions, "runtime"> = {}
): WorkerRuntime {
  const spawnPty = options.spawnPty ?? spawnWorkerPty;
  const maxExecBufferBytes =
    options.maxExecBufferBytes ?? DEFAULT_EXEC_BUFFER_MAX_BYTES;
  const orphanExecTtlMs = options.orphanExecTtlMs ?? DEFAULT_ORPHAN_EXEC_TTL_MS;
  const completedExecTtlMs =
    options.completedExecTtlMs ?? DEFAULT_COMPLETED_EXEC_TTL_MS;

  const adapters = new Map<string, SandboxAdapter>();
  const sandboxes = new Map<string, ActiveSandboxEntry>();
  const execs = new Map<string, TrackedExec>();
  const activeControllers = new Map<
    string,
    { readonly owner: WorkerTransport; readonly controller: AbortController }
  >();
  const activePtys = new Map<string, ActivePtyEntry>();
  const attachedTransports = new Set<WorkerTransport>();
  const idleWaiters = new Set<() => void>();
  let drainingFlag = false;
  let shutdownFlag = false;

  const countActiveExecs = (): number => {
    let count = 0;
    for (const entry of execs.values()) {
      if (entry.state === "running") {
        count += 1;
      }
    }
    return count;
  };

  const notifyIdleIfDrained = (): void => {
    if (countActiveExecs() > 0) {
      return;
    }
    const waiters = [...idleWaiters];
    idleWaiters.clear();
    for (const resolve of waiters) {
      resolve();
    }
  };

  const armOrphanTimer = (entry: TrackedExec): void => {
    if (
      shutdownFlag ||
      entry.state !== "running" ||
      entry.subscriber !== undefined ||
      orphanExecTtlMs <= 0 ||
      entry.orphanTimer !== undefined
    ) {
      return;
    }
    entry.orphanTimer = setTimeout(() => {
      entry.orphanTimer = undefined;
      if (
        !shutdownFlag &&
        entry.state === "running" &&
        entry.subscriber === undefined
      ) {
        entry.controller.abort();
      }
    }, orphanExecTtlMs);
    entry.orphanTimer.unref();
  };

  const armCompletedTimer = (entry: TrackedExec): void => {
    if (shutdownFlag || completedExecTtlMs <= 0) {
      return;
    }
    if (entry.completedTimer !== undefined) {
      clearTimeout(entry.completedTimer);
    }
    entry.completedTimer = setTimeout(() => {
      entry.completedTimer = undefined;
      if (execs.get(entry.execId) === entry && entry.state !== "running") {
        execs.delete(entry.execId);
      }
    }, completedExecTtlMs);
    entry.completedTimer.unref();
  };

  const getAdapter = (
    tier: WorkerIsolationTier,
    image?: string
  ): SandboxAdapter => {
    const key = tier === "container" ? `${tier}:${image ?? ""}` : tier;
    const cached = adapters.get(key);
    if (cached !== undefined) {
      return cached;
    }

    let created: SandboxAdapter;
    if (options.resolveAdapter !== undefined) {
      created = options.resolveAdapter(tier, image);
    } else if (tier === "direct") {
      created = createHostSandboxAdapter({ spawnPty });
    } else if (tier === "os") {
      created = createIsolatedSandboxAdapter({ spawnPty });
    } else {
      if (process.platform !== "darwin") {
        throw new Error(
          `Isolation tier "container" is not supported on platform "${process.platform}".`
        );
      }
      created = createAppleContainerSandboxAdapter({
        ...(image === undefined ? {} : { image }),
        spawnPty,
      });
    }
    adapters.set(key, created);
    return created;
  };

  const requireSandbox = (handleId: string): ActiveSandboxEntry => {
    const entry = sandboxes.get(handleId);
    if (entry === undefined) {
      throw makeCodedError(
        `Unknown sandbox handle "${handleId}".`,
        "UNKNOWN_SANDBOX_HANDLE"
      );
    }
    return entry;
  };

  const detachTransport = (transport: WorkerTransport): void => {
    if (!attachedTransports.delete(transport)) {
      return;
    }

    for (const [id, item] of activeControllers.entries()) {
      if (item.owner === transport) {
        item.controller.abort();
        activeControllers.delete(id);
      }
    }

    for (const [ptyId, entry] of activePtys.entries()) {
      if (entry.owner === transport) {
        activePtys.delete(ptyId);
        entry.disposeData();
        entry.disposeExit();
        entry.pty.kill();
      }
    }

    // Keep in-flight commands alive on transient disconnect and arm orphan TTL.
    for (const entry of execs.values()) {
      if (entry.subscriber?.transport === transport) {
        entry.subscriber = undefined;
        armOrphanTimer(entry);
      }
    }
  };

  const safeSendFrame = (
    targetTransport: WorkerTransport,
    frame: Uint8Array,
    onFailure?: () => void
  ): boolean => {
    try {
      targetTransport.send(frame);
      return true;
    } catch {
      if (onFailure !== undefined) {
        onFailure();
      } else {
        detachTransport(targetTransport);
      }
      return false;
    }
  };

  const attach = (transport: WorkerTransport): WorkerCoreHandle => {
    let detached = false;
    attachedTransports.add(transport);

    const isDetached = (): boolean => detached || shutdownFlag;

    let detachOnly = (): void => {
      if (detached) {
        return;
      }
      detached = true;
      detachTransport(transport);
    };

    const sendFrame = (frame: Uint8Array): boolean => {
      if (isDetached()) {
        return false;
      }
      return safeSendFrame(transport, frame, detachOnly);
    };

    const sendResponse = (
      id: number,
      result?: unknown,
      payload?: Uint8Array
    ): void => {
      sendFrame(
        encodeWorkerFrame(FRAME_RPC_RES, { id, ok: true, result }, payload)
      );
    };

    const sendError = (id: number, error: unknown): void => {
      sendFrame(
        encodeWorkerFrame(FRAME_RPC_RES, {
          id,
          ok: false,
          error: serializeError(error),
        })
      );
    };

    const handleRequest = async (
      id: number,
      method: string,
      params: Record<string, unknown>,
      payload: Uint8Array
    ): Promise<void> => {
      switch (method) {
        case "worker.hello": {
          const brainPayload = parseBrainEndpointsPayload(params);
          if (brainPayload !== null) {
            await options.onBrainEndpointsUpdated?.(brainPayload);
          }
          const hello =
            options.probeCapabilities === undefined
              ? await probeWorkerCapabilities({
                  ...(options.protocolVersion === undefined
                    ? {}
                    : { protocolVersion: options.protocolVersion }),
                  ...(options.workerVersion === undefined
                    ? {}
                    : { workerVersion: options.workerVersion }),
                  ...(options.bundleSha256 === undefined
                    ? {}
                    : { bundleSha256: options.bundleSha256 }),
                  ...(options.supportsSelfUpdate === undefined
                    ? {}
                    : { supportsSelfUpdate: options.supportsSelfUpdate }),
                })
              : await options.probeCapabilities();
          sendResponse(id, hello);
          return;
        }

        case "brain.endpointsUpdated": {
          const brainPayload = parseBrainEndpointsPayload(params);
          if (brainPayload !== null) {
            await options.onBrainEndpointsUpdated?.(brainPayload);
          }
          sendResponse(id, { ok: true });
          return;
        }

        case "worker.ping": {
          sendResponse(id, { ok: true, now: Date.now() });
          return;
        }

        case "worker.update": {
          const targetSha256 =
            typeof params.targetSha256 === "string" &&
            params.targetSha256.trim().length > 0
              ? params.targetSha256.trim()
              : undefined;
          const activeExecCount = countActiveExecs();
          if (options.onUpdateRequested === undefined) {
            sendResponse(id, {
              accepted: false,
              activeExecCount,
              reason: "Worker is not managed by the standalone watchdog.",
            } satisfies WorkerUpdateResult);
            return;
          }
          const result = await options.onUpdateRequested({
            ...(targetSha256 === undefined ? {} : { targetSha256 }),
            activeExecCount,
          });
          sendResponse(id, result);
          return;
        }

        case "fs.validateDir": {
          const targetPath = readString(params.path);
          const result = await validateLocalDir(targetPath);
          sendResponse(id, result);
          return;
        }

        case "sandbox.acquire": {
          const tier =
            (params.tier as WorkerIsolationTier | undefined) ?? "direct";
          const image =
            typeof params.image === "string" ? params.image : undefined;
          const input = params.input as AcquireSandboxInput;
          const adapter = getAdapter(tier, image);
          const handle = await adapter.acquire(input);
          if (shutdownFlag) {
            await handle.dispose?.();
            return;
          }
          const handleId = randomUUID();
          sandboxes.set(handleId, { handle, tier });
          if (detached) {
            // Transport vanished mid-acquire: dispose transient handles cleanly.
            if (handle.physicalId === undefined) {
              sandboxes.delete(handleId);
              await handle.dispose?.();
            }
            return;
          }
          sendResponse(id, {
            handleId,
            description: handle.sandbox.describe(),
            homeDir: input.homeDir ?? homedir(),
            os: detectWorkerOs(),
            ...(handle.physicalId === undefined
              ? {}
              : { physicalId: handle.physicalId }),
          });
          return;
        }

        case "sandbox.release": {
          const handleId = readString(params.handleId);
          const entry = sandboxes.get(handleId);
          if (entry !== undefined) {
            sandboxes.delete(handleId);
            await entry.handle.dispose?.();
          }
          sendResponse(id, { released: true });
          return;
        }

        case "sandbox.disposePhysical": {
          const tier =
            (params.tier as WorkerIsolationTier | undefined) ?? "direct";
          const image =
            typeof params.image === "string" ? params.image : undefined;
          const physicalId = readString(params.physicalId);
          const adapter = getAdapter(tier, image);
          await adapter.disposePhysical?.(physicalId);
          sendResponse(id, { disposed: true });
          return;
        }

        case "fs.readFile": {
          const { handle } = requireSandbox(readString(params.handleId));
          const content = await handle.sandbox.readFile(
            readString(params.path)
          );
          sendResponse(id, { content });
          return;
        }

        case "fs.readFileBuffer": {
          const { handle } = requireSandbox(readString(params.handleId));
          const bytes = await handle.sandbox.readFileBuffer(
            readString(params.path)
          );
          sendResponse(id, { byteLength: bytes.byteLength }, bytes);
          return;
        }

        case "fs.writeFile": {
          const { handle } = requireSandbox(readString(params.handleId));
          const targetPath = readString(params.path);
          if (typeof params.text === "string") {
            await handle.sandbox.writeFile(targetPath, params.text);
          } else {
            await handle.sandbox.writeFile(targetPath, payload);
          }
          sendResponse(id, { ok: true });
          return;
        }

        case "fs.stat": {
          const { handle } = requireSandbox(readString(params.handleId));
          const info = await handle.sandbox.stat(readString(params.path));
          sendResponse(id, {
            isFile: info.isFile,
            isDirectory: info.isDirectory,
            ...(info.isSymbolicLink === undefined
              ? {}
              : { isSymbolicLink: info.isSymbolicLink }),
            ...(info.size === undefined ? {} : { size: info.size }),
            ...(info.mtime === undefined
              ? {}
              : { mtimeMs: info.mtime.getTime() }),
          });
          return;
        }

        case "fs.readdir": {
          const { handle } = requireSandbox(readString(params.handleId));
          const entries = await handle.sandbox.readdir(readString(params.path));
          sendResponse(id, { entries });
          return;
        }

        case "fs.exists": {
          const { handle } = requireSandbox(readString(params.handleId));
          const exists = await handle.sandbox.exists(
            readString(params.path),
            params.options as ExistsOptions | undefined
          );
          sendResponse(id, { exists });
          return;
        }

        case "fs.mkdir": {
          const { handle } = requireSandbox(readString(params.handleId));
          await handle.sandbox.mkdir(
            readString(params.path),
            params.options as { recursive?: boolean } | undefined
          );
          sendResponse(id, { ok: true });
          return;
        }

        case "fs.rm": {
          const { handle } = requireSandbox(readString(params.handleId));
          await handle.sandbox.rm(
            readString(params.path),
            params.options as
              | { recursive?: boolean; force?: boolean }
              | undefined
          );
          sendResponse(id, { ok: true });
          return;
        }

        case "fs.realpath": {
          const { handle } = requireSandbox(readString(params.handleId));
          if (handle.sandbox.realpath === undefined) {
            throw new SandboxOperationUnsupportedError({
              operation: "realpath",
              backend: handle.sandbox.describe().backend,
              options: ["realpath"],
            });
          }
          const canonical = await handle.sandbox.realpath(
            readString(params.path)
          );
          sendResponse(id, { path: canonical });
          return;
        }

        case "fs.readHead": {
          const { handle } = requireSandbox(readString(params.handleId));
          const targetPath = readString(params.path);
          const maxBytes = Number(params.bytes ?? 0);
          let head: Uint8Array;
          if (handle.sandbox.readHead === undefined) {
            const allBytes = await handle.sandbox.readFileBuffer(targetPath);
            head = allBytes.subarray(0, Math.max(0, maxBytes));
          } else {
            head = await handle.sandbox.readHead(targetPath, maxBytes);
          }
          sendResponse(id, { byteLength: head.byteLength }, head);
          return;
        }

        case "fs.readByteStream": {
          const { handle } = requireSandbox(readString(params.handleId));
          const streamId = readString(params.streamId, randomUUID());
          const targetPath = readString(params.path);
          const controller = new AbortController();
          activeControllers.set(streamId, { owner: transport, controller });
          sendResponse(id, { streamId });

          void (async () => {
            let seq = 0;
            try {
              if (handle.sandbox.readByteStream !== undefined) {
                for await (const chunk of handle.sandbox.readByteStream(
                  targetPath,
                  { signal: controller.signal }
                )) {
                  if (isDetached() || controller.signal.aborted) {
                    break;
                  }
                  if (
                    !sendFrame(
                      encodeWorkerFrame(
                        FRAME_STREAM_DATA,
                        { streamId, channel: "bytes", seq: seq++ },
                        chunk
                      )
                    )
                  ) {
                    break;
                  }
                }
              } else {
                const all = await handle.sandbox.readFileBuffer(targetPath);
                if (
                  !isDetached() &&
                  !controller.signal.aborted &&
                  all.byteLength > 0
                ) {
                  sendFrame(
                    encodeWorkerFrame(
                      FRAME_STREAM_DATA,
                      { streamId, channel: "bytes", seq: seq++ },
                      all
                    )
                  );
                }
              }
              if (!isDetached()) {
                sendFrame(
                  encodeWorkerFrame(FRAME_STREAM_END, {
                    streamId,
                    result: { ok: true },
                  })
                );
              }
            } catch (error) {
              if (!isDetached()) {
                sendFrame(
                  encodeWorkerFrame(FRAME_STREAM_END, {
                    streamId,
                    error: serializeError(error),
                  })
                );
              }
            } finally {
              activeControllers.delete(streamId);
            }
          })();
          return;
        }

        case "search.glob": {
          const { handle } = requireSandbox(readString(params.handleId));
          if (handle.sandbox.glob === undefined) {
            throw new SandboxOperationUnsupportedError({
              operation: "glob",
              backend: handle.sandbox.describe().backend,
              options: ["glob"],
            });
          }
          const cancelId =
            typeof params.cancelId === "string" ? params.cancelId : undefined;
          const controller = new AbortController();
          if (cancelId !== undefined) {
            activeControllers.set(cancelId, { owner: transport, controller });
          }
          try {
            const globOptions: SandboxGlobOptions = {
              pattern: readString(params.pattern),
              ...(typeof params.path === "string" ? { path: params.path } : {}),
              ...(typeof params.limit === "number"
                ? { limit: params.limit }
                : {}),
              signal: controller.signal,
            };
            const result = await handle.sandbox.glob(globOptions);
            sendResponse(id, result);
          } finally {
            if (cancelId !== undefined) {
              activeControllers.delete(cancelId);
            }
          }
          return;
        }

        case "search.grep": {
          const { handle } = requireSandbox(readString(params.handleId));
          if (handle.sandbox.grep === undefined) {
            throw new SandboxOperationUnsupportedError({
              operation: "grep",
              backend: handle.sandbox.describe().backend,
              options: ["grep"],
            });
          }
          const cancelId =
            typeof params.cancelId === "string" ? params.cancelId : undefined;
          const controller = new AbortController();
          if (cancelId !== undefined) {
            activeControllers.set(cancelId, { owner: transport, controller });
          }
          try {
            const grepOptions: SandboxGrepOptions = {
              pattern: readString(params.pattern),
              ...(typeof params.path === "string" ? { path: params.path } : {}),
              ...(typeof params.glob === "string" ? { glob: params.glob } : {}),
              ...(typeof params.ignoreCase === "boolean"
                ? { ignoreCase: params.ignoreCase }
                : {}),
              ...(typeof params.literal === "boolean"
                ? { literal: params.literal }
                : {}),
              ...(typeof params.context === "number"
                ? { context: params.context }
                : {}),
              ...(typeof params.limit === "number"
                ? { limit: params.limit }
                : {}),
              signal: controller.signal,
            };
            const result = await handle.sandbox.grep(grepOptions);
            sendResponse(id, result);
          } finally {
            if (cancelId !== undefined) {
              activeControllers.delete(cancelId);
            }
          }
          return;
        }

        case "exec.start": {
          if (drainingFlag) {
            throw makeCodedError(
              "Worker is draining active commands for an update.",
              "WORKER_DRAINING"
            );
          }
          const { handle } = requireSandbox(readString(params.handleId));
          const execId = readString(params.execId, randomUUID());
          const kind = params.kind === "file" ? "file" : "shell";
          const controller = new AbortController();
          const entry: TrackedExec = {
            execId,
            controller,
            buffer: new ExecOutputBuffer(maxExecBufferBytes),
            startedAt: Date.now(),
            state: "running",
            subscriber: {
              transport,
              seq: 0,
              sentBytes: 0,
            },
          };
          execs.set(execId, entry);
          sendResponse(id, { execId });

          const commonOptions = {
            ...(typeof params.cwd === "string" ? { cwd: params.cwd } : {}),
            ...(params.env !== undefined && typeof params.env === "object"
              ? { env: params.env as NodeJS.ProcessEnv }
              : {}),
            ...(params.envMode === "inherit" || params.envMode === "clean"
              ? { envMode: params.envMode as ExecEnvMode }
              : {}),
            ...(params.hasStdin === true ? { stdin: payload } : {}),
            ...(typeof params.timeoutMs === "number"
              ? { timeoutMs: params.timeoutMs }
              : {}),
            signal: controller.signal,
          };

          void (async () => {
            try {
              const onData = (
                channel: "stdout" | "stderr",
                chunk: Buffer
              ): void => {
                if (shutdownFlag) {
                  return;
                }
                const { offset, nextOffset } = entry.buffer.append(
                  channel,
                  chunk
                );
                const sub = entry.subscriber;
                if (sub !== undefined && offset >= sub.sentBytes) {
                  sub.sentBytes = nextOffset;
                  safeSendFrame(
                    sub.transport,
                    encodeWorkerFrame(
                      FRAME_STREAM_DATA,
                      {
                        streamId: execId,
                        channel,
                        seq: sub.seq++,
                        offset,
                      },
                      chunk
                    )
                  );
                }
              };
              const result =
                kind === "file"
                  ? await handle.sandbox.execFile(
                      readString(params.file),
                      readStringArray(params.args),
                      { ...commonOptions, onData }
                    )
                  : await handle.sandbox.exec(readString(params.command), {
                      ...commonOptions,
                      ...(typeof params.shell === "string"
                        ? { shell: params.shell as ShellKind }
                        : {}),
                      onData,
                    });
              entry.state = "exited";
              entry.endedAt = Date.now();
              entry.result = result;
            } catch (error) {
              entry.state = "error";
              entry.endedAt = Date.now();
              entry.error = serializeError(error);
            } finally {
              if (entry.orphanTimer !== undefined) {
                clearTimeout(entry.orphanTimer);
                entry.orphanTimer = undefined;
              }
              const sub = entry.subscriber;
              entry.subscriber = undefined;
              if (!shutdownFlag && sub !== undefined) {
                safeSendFrame(
                  sub.transport,
                  encodeWorkerFrame(FRAME_STREAM_END, {
                    streamId: execId,
                    ...(entry.result === undefined
                      ? {}
                      : { result: entry.result }),
                    ...(entry.error === undefined
                      ? {}
                      : { error: entry.error }),
                  })
                );
              }
              armCompletedTimer(entry);
              notifyIdleIfDrained();
            }
          })();
          return;
        }

        case "exec.resume": {
          const execId = readString(params.execId);
          const rawFromByte = Number(params.fromByte ?? 0);
          const fromByte = Number.isFinite(rawFromByte)
            ? Math.max(0, Math.floor(rawFromByte))
            : 0;
          const entry = execs.get(execId);
          if (entry === undefined) {
            sendResponse(id, {
              execId,
              found: false,
              state: "not_found",
              fromByte,
              totalBytes: 0,
              oldestAvailableByte: 0,
              truncatedBytes: 0,
            } satisfies ExecResumeResult);
            return;
          }

          if (entry.orphanTimer !== undefined) {
            clearTimeout(entry.orphanTimer);
            entry.orphanTimer = undefined;
          }

          const replay = entry.buffer.readFrom(fromByte);
          const sub: ExecSubscriber = {
            transport,
            seq: 0,
            sentBytes: replay.nextByte,
          };
          entry.subscriber = sub;

          sendResponse(id, {
            execId,
            found: true,
            state: entry.state,
            fromByte,
            totalBytes: entry.buffer.totalBytes,
            oldestAvailableByte: entry.buffer.oldestAvailableByte,
            truncatedBytes: replay.truncatedBytes,
          } satisfies ExecResumeResult);

          for (const chunk of replay.chunks) {
            if (isDetached()) {
              return;
            }
            if (
              !sendFrame(
                encodeWorkerFrame(
                  FRAME_STREAM_DATA,
                  {
                    streamId: execId,
                    channel: chunk.channel,
                    seq: sub.seq++,
                    offset: chunk.offset,
                  },
                  chunk.data
                )
              )
            ) {
              return;
            }
          }

          if (entry.state !== "running") {
            entry.subscriber = undefined;
            if (!isDetached()) {
              sendFrame(
                encodeWorkerFrame(FRAME_STREAM_END, {
                  streamId: execId,
                  ...(entry.result === undefined
                    ? {}
                    : { result: entry.result }),
                  ...(entry.error === undefined ? {} : { error: entry.error }),
                })
              );
            }
          }
          return;
        }

        case "exec.status": {
          const execId = readString(params.execId);
          if (execId.length === 0) {
            const activeExecIds: string[] = [];
            for (const item of execs.values()) {
              if (item.state === "running") {
                activeExecIds.push(item.execId);
              }
            }
            sendResponse(id, {
              activeExecCount: activeExecIds.length,
              activeExecIds,
            });
            return;
          }
          const entry = execs.get(execId);
          if (entry === undefined) {
            sendResponse(id, {
              execId,
              found: false,
              state: "not_found",
              totalBytes: 0,
              oldestAvailableByte: 0,
            } satisfies ExecStatusResult);
            return;
          }
          sendResponse(id, {
            execId,
            found: true,
            state: entry.state,
            totalBytes: entry.buffer.totalBytes,
            oldestAvailableByte: entry.buffer.oldestAvailableByte,
            startedAt: entry.startedAt,
            ...(entry.endedAt === undefined ? {} : { endedAt: entry.endedAt }),
            ...(entry.result === undefined ? {} : { result: entry.result }),
            ...(entry.error === undefined ? {} : { error: entry.error }),
          } satisfies ExecStatusResult);
          return;
        }

        case "exec.kill":
        case "stream.cancel": {
          const targetId =
            readString(params.execId) || readString(params.streamId);
          const trackedExec = execs.get(targetId);
          if (trackedExec !== undefined) {
            if (trackedExec.orphanTimer !== undefined) {
              clearTimeout(trackedExec.orphanTimer);
              trackedExec.orphanTimer = undefined;
            }
            trackedExec.controller.abort();
          }
          const active = activeControllers.get(targetId);
          if (active !== undefined) {
            active.controller.abort();
            activeControllers.delete(targetId);
          }
          sendResponse(id, { ok: true });
          return;
        }

        case "pty.open": {
          const { handle } = requireSandbox(readString(params.handleId));
          if (handle.sandbox.openPty === undefined) {
            throw new SandboxOperationUnsupportedError({
              operation: "openPty",
              backend: handle.sandbox.describe().backend,
              options: ["openPty"],
            });
          }
          const ptyId = readString(params.ptyId, randomUUID());
          const ptyOptions: SandboxPtyOptions = {
            cols: Number(params.cols ?? 80),
            rows: Number(params.rows ?? 24),
            ...(typeof params.cwd === "string" ? { cwd: params.cwd } : {}),
            ...(typeof params.shell === "string"
              ? { shell: params.shell }
              : {}),
            ...(Array.isArray(params.args)
              ? { args: readStringArray(params.args) }
              : {}),
            ...(params.env !== undefined && typeof params.env === "object"
              ? { env: params.env as NodeJS.ProcessEnv }
              : {}),
          };
          const pty = await handle.sandbox.openPty(ptyOptions);
          if (isDetached()) {
            try {
              pty.kill();
            } catch {
              // Ignore kill failures on an already-closed PTY.
            }
            return;
          }
          let seq = 0;
          let ptyExited = false;
          const dataSub = pty.onData((chunk) => {
            if (isDetached()) {
              return;
            }
            sendFrame(
              encodeWorkerFrame(
                FRAME_STREAM_DATA,
                { streamId: ptyId, channel: "pty", seq: seq++ },
                chunk
              )
            );
          });
          const exitSub = pty.onExit(({ exitCode }) => {
            ptyExited = true;
            const existing = activePtys.get(ptyId);
            if (existing !== undefined) {
              activePtys.delete(ptyId);
              existing.disposeData();
              existing.disposeExit();
            } else {
              dataSub.dispose();
            }
            if (!isDetached()) {
              sendFrame(
                encodeWorkerFrame(FRAME_STREAM_END, {
                  streamId: ptyId,
                  result: { exitCode },
                })
              );
            }
          });
          if (ptyExited) {
            dataSub.dispose();
            exitSub.dispose();
          } else {
            activePtys.set(ptyId, {
              owner: transport,
              pty,
              disposeData: () => dataSub.dispose(),
              disposeExit: () => exitSub.dispose(),
            });
          }
          sendResponse(id, { ptyId, pid: pty.pid });
          return;
        }

        case "pty.write": {
          const entry = activePtys.get(readString(params.ptyId));
          if (entry !== undefined) {
            entry.pty.write(payload);
          }
          sendResponse(id, { ok: true });
          return;
        }

        case "pty.resize": {
          const entry = activePtys.get(readString(params.ptyId));
          if (entry !== undefined) {
            entry.pty.resize(
              Number(params.cols ?? 80),
              Number(params.rows ?? 24)
            );
          }
          sendResponse(id, { ok: true });
          return;
        }

        case "pty.pause": {
          const entry = activePtys.get(readString(params.ptyId));
          entry?.pty.pause();
          sendResponse(id, { ok: true });
          return;
        }

        case "pty.resume": {
          const entry = activePtys.get(readString(params.ptyId));
          entry?.pty.resume();
          sendResponse(id, { ok: true });
          return;
        }

        case "pty.kill": {
          const ptyId = readString(params.ptyId);
          const entry = activePtys.get(ptyId);
          if (entry !== undefined) {
            activePtys.delete(ptyId);
            entry.disposeData();
            entry.disposeExit();
            entry.pty.kill();
          }
          sendResponse(id, { ok: true });
          return;
        }

        default: {
          throw new Error(`Unknown worker RPC method "${method}".`);
        }
      }
    };

    const offFrame = transport.onFrame((rawFrame) => {
      if (isDetached()) {
        return;
      }
      let decoded;
      try {
        decoded = decodeWorkerFrame(rawFrame);
      } catch {
        return;
      }
      if (decoded.type !== FRAME_RPC_REQ) {
        return;
      }
      const { id, method } = decoded.header;
      const params =
        decoded.header.params !== undefined &&
        typeof decoded.header.params === "object" &&
        decoded.header.params !== null
          ? (decoded.header.params as Record<string, unknown>)
          : {};
      void handleRequest(id, method, params, decoded.payload).catch(
        (error: unknown) => {
          sendError(id, error);
        }
      );
    });

    detachOnly = (): void => {
      if (detached) {
        return;
      }
      detached = true;
      offFrame();
      offClose();
      detachTransport(transport);
    };

    const offClose = transport.onClose(() => {
      detachOnly();
    });

    return {
      close(): Promise<void> {
        detachOnly();
        transport.close(1000, "worker detached");
        return Promise.resolve();
      },
    };
  };

  const waitForIdle = async (timeoutMs = 0): Promise<boolean> => {
    if (countActiveExecs() === 0 || shutdownFlag) {
      return true;
    }
    const { promise, resolve } = Promise.withResolvers<boolean>();
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (value: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      idleWaiters.delete(onIdle);
      resolve(value);
    };
    const onIdle = (): void => {
      settle(true);
    };
    idleWaiters.add(onIdle);
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        settle(countActiveExecs() === 0);
      }, timeoutMs);
      timer.unref();
    }
    return await promise;
  };

  const shutdown = async (): Promise<void> => {
    if (shutdownFlag) {
      return;
    }
    shutdownFlag = true;
    attachedTransports.clear();

    for (const entry of execs.values()) {
      clearExecTimers(entry);
      entry.subscriber = undefined;
      if (entry.state === "running") {
        entry.controller.abort();
      }
    }
    execs.clear();

    for (const item of activeControllers.values()) {
      item.controller.abort();
    }
    activeControllers.clear();

    for (const entry of activePtys.values()) {
      entry.disposeData();
      entry.disposeExit();
      entry.pty.kill();
    }
    activePtys.clear();

    const handles = [...sandboxes.values()];
    sandboxes.clear();
    await Promise.all(
      handles.map(async ({ handle }) => {
        try {
          // Keep handles with a persisted Physical Id alive across reconnects.
          if (handle.physicalId === undefined) {
            await handle.dispose?.();
          }
        } catch {
          // Ignore cleanup errors on shutdown.
        }
      })
    );

    const waiters = [...idleWaiters];
    idleWaiters.clear();
    for (const resolve of waiters) {
      resolve();
    }
  };

  return {
    get activeExecCount() {
      return countActiveExecs();
    },
    get isShutdown() {
      return shutdownFlag;
    },
    attach,
    beginDrain() {
      drainingFlag = true;
    },
    waitForIdle,
    shutdown,
  };
}

/**
 * Bind a `WorkerCore` RPC handler onto one `WorkerTransport`.
 *
 * When `options.runtime` is provided, closing the transport detaches without
 * shutting down the shared runtime. Otherwise an owned runtime is created and
 * shut down when the transport closes or `close()` is called.
 */
export function createWorkerCore(
  transport: WorkerTransport,
  options: WorkerCoreOptions = {}
): WorkerCoreHandle {
  if (options.runtime !== undefined) {
    return options.runtime.attach(transport);
  }

  const ownedRuntime = createWorkerRuntime(options);
  const handle = ownedRuntime.attach(transport);
  const offClose = transport.onClose(() => {
    void ownedRuntime.shutdown();
  });

  return {
    async close(): Promise<void> {
      offClose();
      await handle.close();
      await ownedRuntime.shutdown();
    },
  };
}
