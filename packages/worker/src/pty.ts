/**
 * Worker-side interactive PTY spawner.
 *
 * Uses `@lydell/node-pty` when installed alongside the Worker (full terminal
 * emulation and resize). Falls back to a child shell process with piped stdio
 * on bare single-file Worker installs where native bindings are absent.
 */
import { spawn } from "node:child_process";

import type {
  SandboxPty,
  SandboxPtyOptions,
  SandboxPtySubscription,
} from "@workspace/sandbox";

interface NodePtyInstance {
  readonly pid: number;
  write(data: string | Buffer): void;
  resize(cols: number, rows: number): void;
  pause(): void;
  resume(): void;
  kill(): void;
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: { exitCode: number }) => void): { dispose(): void };
}

interface NodePtyModule {
  spawn(
    file: string,
    args: string[],
    options: {
      cols: number;
      rows: number;
      cwd: string;
      env: Record<string, string>;
      name: string;
      encoding: null;
    }
  ): NodePtyInstance;
}

let cachedNodePty: NodePtyModule | null | undefined;

async function loadNodePty(): Promise<NodePtyModule | null> {
  if (cachedNodePty !== undefined) {
    return cachedNodePty;
  }
  try {
    const spec = "@lydell/node-pty";
    const loaded = (await import(spec)) as
      | NodePtyModule
      | { default?: NodePtyModule };
    const mod =
      "default" in loaded && loaded.default !== undefined
        ? loaded.default
        : (loaded as NodePtyModule);
    cachedNodePty = typeof mod.spawn === "function" ? mod : null;
  } catch {
    cachedNodePty = null;
  }
  return cachedNodePty;
}

function cleanEnvironment(
  extraEnv?: NodeJS.ProcessEnv
): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      environment[key] = value;
    }
  }
  if (extraEnv !== undefined) {
    for (const [key, value] of Object.entries(extraEnv)) {
      if (value !== undefined) {
        environment[key] = value;
      }
    }
  }
  environment.COLORTERM ??= "truecolor";
  environment.TERM = "xterm-256color";
  return environment;
}

function defaultShell(): { args: string[]; file: string } {
  if (process.platform === "win32") {
    return { args: [], file: process.env.ComSpec ?? "powershell.exe" };
  }
  return {
    args: ["-l"],
    file:
      process.env.SHELL?.trim() ||
      (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh"),
  };
}

/** Spawn a piped child shell fallback when `@lydell/node-pty` is unavailable. */
export function spawnFallbackShellPty(
  file: string,
  args: string[],
  cwd: string,
  env: Record<string, string>
): SandboxPty {
  const child = spawn(file, args, {
    cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });

  const dataListeners = new Set<(data: Buffer) => void>();
  const exitListeners = new Set<(event: { exitCode: number }) => void>();
  let exited = false;
  let exitCode = 0;

  const emitData = (chunk: Buffer): void => {
    for (const listener of dataListeners) {
      listener(chunk);
    }
  };

  const finish = (code: number): void => {
    if (exited) {
      return;
    }
    exited = true;
    exitCode = code;
    for (const listener of exitListeners) {
      listener({ exitCode });
    }
  };

  child.stdout?.on("data", (chunk: Buffer) => emitData(chunk));
  child.stderr?.on("data", (chunk: Buffer) => emitData(chunk));
  child.on("error", () => {
    finish(1);
  });
  child.on("close", (code) => {
    finish(code ?? 0);
  });

  return {
    pid: child.pid ?? 0,
    write(data: Uint8Array): void {
      if (!exited) {
        child.stdin?.write(Buffer.from(data));
      }
    },
    resize(): void {
      // Piped fallback has no kernel PTY window size.
    },
    pause(): void {
      child.stdout?.pause();
      child.stderr?.pause();
    },
    resume(): void {
      child.stdout?.resume();
      child.stderr?.resume();
    },
    kill(): void {
      if (!exited) {
        child.kill();
      }
    },
    onData(listener: (data: Buffer) => void): SandboxPtySubscription {
      dataListeners.add(listener);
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
        queueMicrotask(() => listener({ exitCode }));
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
}

/** Open an interactive PTY on the current Worker host. */
export async function spawnWorkerPty(
  options: SandboxPtyOptions & { readonly cwd: string }
): Promise<SandboxPty> {
  const defaults = defaultShell();
  const file = options.shell ?? defaults.file;
  const args = [...(options.args ?? defaults.args)];
  const env = cleanEnvironment(options.env);
  const nodePty = await loadNodePty();

  if (nodePty === null) {
    return spawnFallbackShellPty(file, args, options.cwd, env);
  }

  const processPty = nodePty.spawn(file, args, {
    cols: options.cols,
    cwd: options.cwd,
    encoding: null,
    env,
    name: "xterm-256color",
    rows: options.rows,
  });

  return {
    pid: processPty.pid,
    write(data: Uint8Array): void {
      processPty.write(Buffer.from(data));
    },
    resize(cols: number, rows: number): void {
      processPty.resize(cols, rows);
    },
    pause(): void {
      processPty.pause();
    },
    resume(): void {
      processPty.resume();
    },
    kill(): void {
      try {
        processPty.kill();
      } catch {
        // Ignore kill calls on an already-exited PTY.
      }
    },
    onData(listener: (data: Buffer) => void): SandboxPtySubscription {
      const disposable = processPty.onData((chunk: string) => {
        const value: unknown = chunk;
        listener(
          Buffer.isBuffer(value) ? value : Buffer.from(String(value), "utf-8")
        );
      });
      return { dispose: () => disposable.dispose() };
    },
    onExit(
      listener: (event: { exitCode: number }) => void
    ): SandboxPtySubscription {
      const disposable = processPty.onExit(({ exitCode }) => {
        listener({ exitCode });
      });
      return { dispose: () => disposable.dispose() };
    },
  };
}
