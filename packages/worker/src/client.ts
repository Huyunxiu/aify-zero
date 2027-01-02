/**
 * Brain-side RPC client wrapping a `WorkerTransport` as a `SandboxAdapter` and
 * `RemoteComputerClient`-compatible execution seam.
 */
import { randomUUID } from "node:crypto";
import { posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";

import {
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
} from "./protocol";
import type {
  StreamChannel,
  WorkerBrainEndpointsPayload,
  WorkerHelloResult,
  WorkerIsolationTier,
  WorkerOs,
  WorkerRpcErrorPayload,
  WorkerTransport,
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
  readonly onData: (channel: StreamChannel, payload: Uint8Array) => void;
  readonly onEnd: (result?: unknown, error?: WorkerRpcErrorPayload) => void;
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

export interface WorkerClient {
  readonly isClosed: boolean;
  hello(params?: WorkerBrainEndpointsPayload): Promise<WorkerHelloResult>;
  updateEndpoints(
    payload: WorkerBrainEndpointsPayload
  ): Promise<{ readonly ok: boolean }>;
  ping(): Promise<{ readonly ok: boolean; readonly now: number }>;
  validateDir(path: string): Promise<ValidateDirResult>;
  resolveAdapter(
    tier: WorkerIsolationTier,
    image: string | undefined
  ): SandboxAdapter;
  onClose(listener: (reason?: string) => void): () => void;
  close(code?: number, reason?: string): void;
}

/** Create a Brain-side RPC client over any `WorkerTransport`. */
export function createWorkerClient(transport: WorkerTransport): WorkerClient {
  let nextRpcId = 1;
  let closed = false;
  let closeReason = "Worker transport closed.";
  const pending = new Map<number, PendingRpc>();
  const streams = new Map<string, StreamCallbacks>();
  const closeListeners = new Set<(reason?: string) => void>();

  const failAll = (reason?: string): void => {
    if (closed) {
      return;
    }
    closed = true;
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
    for (const listener of closeListeners) {
      listener(closeReason);
    }
  };

  const offFrame = transport.onFrame((rawFrame) => {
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
      const stream = streams.get(decoded.header.streamId);
      stream?.onData(decoded.header.channel, decoded.payload);
      return;
    }

    if (decoded.type === FRAME_STREAM_END) {
      const stream = streams.get(decoded.header.streamId);
      if (stream !== undefined) {
        streams.delete(decoded.header.streamId);
        stream.onEnd(decoded.header.result, decoded.header.error);
      }
    }
  });

  const offClose = transport.onClose((reason) => {
    failAll(reason);
  });

  const call = (
    method: string,
    params?: unknown,
    payload?: Uint8Array
  ): Promise<{ readonly result: unknown; readonly payload: Uint8Array }> => {
    if (closed) {
      return Promise.reject(new Error(closeReason));
    }
    const id = nextRpcId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        transport.send(
          encodeWorkerFrame(FRAME_RPC_REQ, { id, method, params }, payload)
        );
      } catch (error) {
        pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  };

  const createRemoteSandbox = (meta: {
    readonly handleId: string;
    readonly description: SandboxDescription;
    readonly homeDir: string;
    readonly os: WorkerOs;
  }): Sandbox => {
    const { handleId, description, homeDir, os } = meta;

    const runRemoteExec = async (
      params: Record<string, unknown>,
      options: {
        readonly stdin?: string | Uint8Array;
        readonly signal?: AbortSignal;
        readonly onData?: (channel: "stdout" | "stderr", chunk: Buffer) => void;
      }
    ): Promise<ExecResult> => {
      if (options.signal?.aborted) {
        return {
          exitCode: null,
          signal: null,
          timedOut: false,
          aborted: true,
          durationMs: 0,
        };
      }

      const execId = randomUUID();
      const stdinBytes =
        options.stdin === undefined
          ? undefined
          : typeof options.stdin === "string"
            ? new TextEncoder().encode(options.stdin)
            : options.stdin;

      return await new Promise<ExecResult>((resolve, reject) => {
        let settled = false;
        const onAbort = (): void => {
          void call("exec.kill", { execId }).catch(() => undefined);
        };
        const cleanup = (): void => {
          options.signal?.removeEventListener("abort", onAbort);
          streams.delete(execId);
        };

        streams.set(execId, {
          onData(channel, chunk) {
            if (channel === "stdout" || channel === "stderr") {
              options.onData?.(channel, Buffer.from(chunk));
            }
          },
          onEnd(result, error) {
            if (settled) {
              return;
            }
            settled = true;
            cleanup();
            if (error !== undefined) {
              reject(deserializeError(error));
              return;
            }
            resolve(result as ExecResult);
          },
        });

        options.signal?.addEventListener("abort", onAbort, { once: true });

        void call(
          "exec.start",
          {
            ...params,
            handleId,
            execId,
            hasStdin: stdinBytes !== undefined,
          },
          stdinBytes
        ).catch((error: unknown) => {
          if (settled) {
            return;
          }
          settled = true;
          cleanup();
          reject(error instanceof Error ? error : new Error(String(error)));
        });
      });
    };

    const readByteStream = async function* readByteStream(
      targetPath: string,
      options?: { readonly signal?: AbortSignal }
    ): AsyncIterable<Uint8Array> {
      if (options?.signal?.aborted) {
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

      options?.signal?.addEventListener("abort", onAbort, { once: true });

      const waitForNext = async (): Promise<void> => {
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
      };

      try {
        await call("fs.readByteStream", {
          handleId,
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
        options?.signal?.removeEventListener("abort", onAbort);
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

    return {
      describe(): SandboxDescription {
        return description;
      },

      async exec(
        command: string,
        options: ExecOptions = {}
      ): Promise<ExecResult> {
        return await runRemoteExec(
          {
            kind: "shell",
            command,
            ...(options.shell === undefined ? {} : { shell: options.shell }),
            ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
            ...(options.env === undefined ? {} : { env: options.env }),
            ...(options.envMode === undefined
              ? {}
              : { envMode: options.envMode }),
            ...(options.timeoutMs === undefined
              ? {}
              : { timeoutMs: options.timeoutMs }),
          },
          options
        );
      },

      async execFile(
        file: string,
        args: readonly string[] = [],
        options: ExecFileOptions = {}
      ): Promise<ExecResult> {
        return await runRemoteExec(
          {
            kind: "file",
            file,
            args: [...args],
            ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
            ...(options.env === undefined ? {} : { env: options.env }),
            ...(options.envMode === undefined
              ? {}
              : { envMode: options.envMode }),
            ...(options.timeoutMs === undefined
              ? {}
              : { timeoutMs: options.timeoutMs }),
          },
          options
        );
      },

      async readFile(targetPath: string): Promise<string> {
        const { result } = await call("fs.readFile", {
          handleId,
          path: targetPath,
        });
        return (result as { content: string }).content;
      },

      async readFileBuffer(targetPath: string): Promise<Uint8Array> {
        const { payload } = await call("fs.readFileBuffer", {
          handleId,
          path: targetPath,
        });
        return new Uint8Array(payload);
      },

      async writeFile(
        targetPath: string,
        content: string | Uint8Array
      ): Promise<void> {
        if (typeof content === "string") {
          await call("fs.writeFile", {
            handleId,
            path: targetPath,
            text: content,
          });
          return;
        }
        await call("fs.writeFile", { handleId, path: targetPath }, content);
      },

      async stat(targetPath: string): Promise<FileStat> {
        const { result } = await call("fs.stat", {
          handleId,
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
        const { result } = await call("fs.readdir", {
          handleId,
          path: targetPath,
        });
        return (result as { entries: DirEntry[] }).entries;
      },

      async exists(
        targetPath: string,
        options?: ExistsOptions
      ): Promise<boolean> {
        const { result } = await call("fs.exists", {
          handleId,
          path: targetPath,
          ...(options === undefined ? {} : { options }),
        });
        return (result as { exists: boolean }).exists;
      },

      async mkdir(
        targetPath: string,
        options?: { recursive?: boolean }
      ): Promise<void> {
        await call("fs.mkdir", {
          handleId,
          path: targetPath,
          ...(options === undefined ? {} : { options }),
        });
      },

      async rm(
        targetPath: string,
        options?: { recursive?: boolean; force?: boolean }
      ): Promise<void> {
        await call("fs.rm", {
          handleId,
          path: targetPath,
          ...(options === undefined ? {} : { options }),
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
        const { result } = await call("fs.realpath", {
          handleId,
          path: targetPath,
        });
        return (result as { path: string }).path;
      },

      readByteStream,
      readTextStream,

      async readHead(targetPath: string, bytes: number): Promise<Uint8Array> {
        const { payload } = await call("fs.readHead", {
          handleId,
          path: targetPath,
          bytes,
        });
        return new Uint8Array(payload);
      },

      async glob(options: SandboxGlobOptions): Promise<SandboxGlobResult> {
        if (options.signal?.aborted) {
          return { paths: [], aborted: true, exitCode: null };
        }
        const cancelId = randomUUID();
        const onAbort = (): void => {
          void call("stream.cancel", { streamId: cancelId }).catch(
            () => undefined
          );
        };
        options.signal?.addEventListener("abort", onAbort, { once: true });
        try {
          const { result } = await call("search.glob", {
            handleId,
            cancelId,
            pattern: options.pattern,
            ...(options.path === undefined ? {} : { path: options.path }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          });
          return result as SandboxGlobResult;
        } finally {
          options.signal?.removeEventListener("abort", onAbort);
        }
      },

      async grep(options: SandboxGrepOptions): Promise<SandboxGrepResult> {
        if (options.signal?.aborted) {
          return { output: "", aborted: true, exitCode: null };
        }
        const cancelId = randomUUID();
        const onAbort = (): void => {
          void call("stream.cancel", { streamId: cancelId }).catch(
            () => undefined
          );
        };
        options.signal?.addEventListener("abort", onAbort, { once: true });
        try {
          const { result } = await call("search.grep", {
            handleId,
            cancelId,
            pattern: options.pattern,
            ...(options.path === undefined ? {} : { path: options.path }),
            ...(options.glob === undefined ? {} : { glob: options.glob }),
            ...(options.ignoreCase === undefined
              ? {}
              : { ignoreCase: options.ignoreCase }),
            ...(options.literal === undefined
              ? {}
              : { literal: options.literal }),
            ...(options.context === undefined
              ? {}
              : { context: options.context }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          });
          return result as SandboxGrepResult;
        } finally {
          options.signal?.removeEventListener("abort", onAbort);
        }
      },

      async openPty(options: SandboxPtyOptions): Promise<SandboxPty> {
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
          const { result } = await call("pty.open", {
            handleId,
            ptyId,
            cols: options.cols,
            rows: options.rows,
            ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
            ...(options.shell === undefined ? {} : { shell: options.shell }),
            ...(options.args === undefined ? {} : { args: [...options.args] }),
            ...(options.env === undefined ? {} : { env: options.env }),
          });
          ({ pid } = result as { pid: number });
        } catch (error) {
          streams.delete(ptyId);
          throw error;
        }

        return {
          pid,
          write(data: Uint8Array): void {
            if (!exited && !closed) {
              void call("pty.write", { ptyId }, data).catch(() => undefined);
            }
          },
          resize(cols: number, rows: number): void {
            if (!exited && !closed) {
              void call("pty.resize", { ptyId, cols, rows }).catch(
                () => undefined
              );
            }
          },
          pause(): void {
            if (!exited && !closed) {
              void call("pty.pause", { ptyId }).catch(() => undefined);
            }
          },
          resume(): void {
            if (!exited && !closed) {
              void call("pty.resume", { ptyId }).catch(() => undefined);
            }
          },
          kill(): void {
            if (!exited && !closed) {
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
  };

  return {
    get isClosed() {
      return closed;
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
          const sandbox = createRemoteSandbox(acquired);
          return {
            sandbox,
            ...(acquired.physicalId === undefined
              ? {}
              : { physicalId: acquired.physicalId }),
            async dispose(): Promise<void> {
              if (closed) {
                return;
              }
              await call("sandbox.release", {
                handleId: acquired.handleId,
              }).catch(() => undefined);
            },
          };
        },
        async disposePhysical(physicalId: string): Promise<void> {
          if (closed) {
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

    onClose(listener: (reason?: string) => void): () => void {
      if (closed) {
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
      transport.close(code, reason);
      failAll(reason);
    },
  };
}
