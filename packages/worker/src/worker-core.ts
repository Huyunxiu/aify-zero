/**
 * Transport-agnostic Worker core runtime.
 *
 * Serves the unified Worker RPC and binary-stream protocol over any
 * `WorkerTransport` (in-process, Reverse WebSocket, or future SSH stdio).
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
  WorkerBrainEndpointsPayload,
  WorkerHelloResult,
  WorkerIsolationTier,
  WorkerOs,
  WorkerRpcErrorPayload,
  WorkerTransport,
} from "./protocol";
import { spawnWorkerPty } from "./pty";

const DEFAULT_WORKER_VERSION = "0.1.0";

const WORKER_CAPABILITIES = [
  "fs",
  "search",
  "exec",
  "pty",
  "validate-dir",
] as const;

export interface WorkerCoreOptions {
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
  /** Callback invoked whenever the Brain delivers refreshed endpoints via `worker.hello` or `brain.endpointsUpdated`. */
  readonly onBrainEndpointsUpdated?: (
    payload: WorkerBrainEndpointsPayload
  ) => void | Promise<void>;
}

export interface WorkerCoreHandle {
  close(): Promise<void>;
}

interface ActiveSandboxEntry {
  readonly handle: SandboxHandle;
  readonly tier: WorkerIsolationTier;
}

interface ActivePtyEntry {
  readonly pty: SandboxPty;
  readonly disposeData: () => void;
  readonly disposeExit: () => void;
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
  } = {}
): Promise<WorkerHelloResult> {
  const probed = await probeHostCapabilities();

  return {
    protocolVersion: options.protocolVersion ?? WORKER_PROTOCOL_VERSION,
    os: probed.os ?? detectWorkerOs(),
    arch: probed.arch,
    hostname: osHostname(),
    shells: [...probed.shells],
    supportedIsolationTiers: [...probed.supportedIsolationTiers],
    capabilities: [...WORKER_CAPABILITIES],
    workerVersion: options.workerVersion ?? DEFAULT_WORKER_VERSION,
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
 * Bind a `WorkerCore` RPC handler onto one `WorkerTransport`.
 */
export function createWorkerCore(
  transport: WorkerTransport,
  options: WorkerCoreOptions = {}
): WorkerCoreHandle {
  const spawnPty = options.spawnPty ?? spawnWorkerPty;
  const adapters = new Map<string, SandboxAdapter>();
  const sandboxes = new Map<string, ActiveSandboxEntry>();
  const activeControllers = new Map<string, AbortController>();
  const activePtys = new Map<string, ActivePtyEntry>();
  let closed = false;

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
      throw new Error(`Unknown sandbox handle "${handleId}".`);
    }
    return entry;
  };

  const sendResponse = (
    id: number,
    result?: unknown,
    payload?: Uint8Array
  ): void => {
    if (closed) {
      return;
    }
    transport.send(
      encodeWorkerFrame(FRAME_RPC_RES, { id, ok: true, result }, payload)
    );
  };

  const sendError = (id: number, error: unknown): void => {
    if (closed) {
      return;
    }
    transport.send(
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
        if (closed) {
          await handle.dispose?.();
          return;
        }
        const handleId = randomUUID();
        sandboxes.set(handleId, { handle, tier });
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
        const content = await handle.sandbox.readFile(readString(params.path));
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
          params.options as { recursive?: boolean; force?: boolean } | undefined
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
        activeControllers.set(streamId, controller);
        sendResponse(id, { streamId });

        void (async () => {
          let seq = 0;
          try {
            if (handle.sandbox.readByteStream !== undefined) {
              for await (const chunk of handle.sandbox.readByteStream(
                targetPath,
                { signal: controller.signal }
              )) {
                if (closed || controller.signal.aborted) {
                  break;
                }
                transport.send(
                  encodeWorkerFrame(
                    FRAME_STREAM_DATA,
                    { streamId, channel: "bytes", seq: seq++ },
                    chunk
                  )
                );
              }
            } else {
              const all = await handle.sandbox.readFileBuffer(targetPath);
              if (!closed && !controller.signal.aborted && all.byteLength > 0) {
                transport.send(
                  encodeWorkerFrame(
                    FRAME_STREAM_DATA,
                    { streamId, channel: "bytes", seq: seq++ },
                    all
                  )
                );
              }
            }
            if (!closed) {
              transport.send(
                encodeWorkerFrame(FRAME_STREAM_END, {
                  streamId,
                  result: { ok: true },
                })
              );
            }
          } catch (error) {
            if (!closed) {
              transport.send(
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
          activeControllers.set(cancelId, controller);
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
          activeControllers.set(cancelId, controller);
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
        const { handle } = requireSandbox(readString(params.handleId));
        const execId = readString(params.execId, randomUUID());
        const kind = params.kind === "file" ? "file" : "shell";
        const controller = new AbortController();
        activeControllers.set(execId, controller);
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
          let seq = 0;
          try {
            const onData = (
              channel: "stdout" | "stderr",
              chunk: Buffer
            ): void => {
              if (closed) {
                return;
              }
              transport.send(
                encodeWorkerFrame(
                  FRAME_STREAM_DATA,
                  { streamId: execId, channel, seq: seq++ },
                  chunk
                )
              );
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
            if (!closed) {
              transport.send(
                encodeWorkerFrame(FRAME_STREAM_END, {
                  streamId: execId,
                  result,
                })
              );
            }
          } catch (error) {
            if (!closed) {
              transport.send(
                encodeWorkerFrame(FRAME_STREAM_END, {
                  streamId: execId,
                  error: serializeError(error),
                })
              );
            }
          } finally {
            activeControllers.delete(execId);
          }
        })();
        return;
      }

      case "exec.kill":
      case "stream.cancel": {
        const targetId =
          readString(params.execId) || readString(params.streamId);
        const controller = activeControllers.get(targetId);
        if (controller !== undefined) {
          controller.abort();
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
          ...(typeof params.shell === "string" ? { shell: params.shell } : {}),
          ...(Array.isArray(params.args)
            ? { args: readStringArray(params.args) }
            : {}),
          ...(params.env !== undefined && typeof params.env === "object"
            ? { env: params.env as NodeJS.ProcessEnv }
            : {}),
        };
        const pty = await handle.sandbox.openPty(ptyOptions);
        if (closed) {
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
          if (closed) {
            return;
          }
          transport.send(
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
          if (!closed) {
            transport.send(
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

  const cleanup = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;

    for (const controller of activeControllers.values()) {
      controller.abort();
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
  };

  const offFrame = transport.onFrame((rawFrame) => {
    if (closed) {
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

  const offClose = transport.onClose(() => {
    void cleanup();
  });

  return {
    async close(): Promise<void> {
      offFrame();
      offClose();
      await cleanup();
      transport.close(1000, "worker closed");
    },
  };
}
