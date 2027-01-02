/**
 * 本机适配器：把 server 进程所在的这台机器映射成沙箱。
 *
 * 它不提供隔离，只把当前的进程与文件系统能力包成统一的沙箱面。命令执行复用
 * agent 包里的进程内核（`../exec.ts`），文件动词直连 `node:fs/promises`，
 * 语义与旧工具逐条对齐。
 */
import { constants, createReadStream } from "node:fs";
import {
  access,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

import { resolveSandboxExecEnv } from "../env";
import { runShell } from "../exec";
import { resolveSandboxPath } from "../paths";
import type {
  AcquireSandboxInput,
  DirEntry,
  ExecCommonOptions,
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
  SandboxPtySpawner,
  ShellKind,
} from "../types";
import { defaultBashShell, defaultPowerShell } from "./resolve";
import { getRipgrepAvailable, getRipgrepPath } from "./ripgrep";
import { defaultShellProgram, shellProgramArgv } from "./shell-program";

/** 适配器名字，同时写进 `describe().backend`。 */
export const HOST_BACKEND = "host";

/** Options for configuring the in-process Local Computer host sandbox adapter. */
export interface HostSandboxOptions {
  /** Optional host PTY spawner injected by the server runtime. */
  readonly spawnPty?: SandboxPtySpawner;
  /** Optional ripgrep availability check override (used by tests). */
  readonly ripgrepAvailable?: () => Promise<boolean>;
  /** Optional ripgrep executable path override (used by tests). */
  readonly ripgrepPath?: () => string;
}

/**
 * 探测本机能跑的 shell 方言。
 *
 * 每次调用都重新问一次：可执行文件可能在进程启动后出现或消失，缓存一份结果
 * 会让 `describe()` 与 `exec()` 的判断不一致。
 */
function detectShells(): ShellKind[] {
  const shells: ShellKind[] = [];
  if (defaultBashShell() !== undefined) {
    shells.push("bash");
  }
  if (defaultPowerShell() !== undefined) {
    shells.push("powershell");
  }
  // `cmd` 只在 Windows 上存在，且没有对应工具；它让省略方言的内部命令有路可走。
  if (process.platform === "win32") {
    shells.push("cmd");
  }
  return shells;
}

/** 建一个本机沙箱适配器。适配器本身无状态，会话资源由宿主管理。 */
export function createHostSandboxAdapter(
  options: HostSandboxOptions = {}
): SandboxAdapter {
  return {
    name: HOST_BACKEND,
    // 用 Promise 包住构造：缺少项目目录时抛的错要变成 rejection，而不是同步
    // 抛出，调用方才能统一用 await 处理。
    acquire: (input: AcquireSandboxInput): Promise<SandboxHandle> =>
      new Promise<SandboxHandle>((resolve) => {
        resolve({ sandbox: new HostSandbox(input, options) });
      }),
  };
}

/**
 * 直接建一个本机沙箱，不经过适配器的 Promise 外壳。
 *
 * 测试和不需要复用的调用方用它；需要按会话缓存实例的宿主用 `acquire`。
 */
export function createHostSandbox(
  input: AcquireSandboxInput,
  options: HostSandboxOptions = {}
): Sandbox {
  return new HostSandbox(input, options);
}

/** 一台本机上的沙箱。`id` 对它没有意义：同一台机器只有一个文件系统。 */
class HostSandbox implements Sandbox {
  readonly #cwd: string;
  readonly #roots: readonly string[];
  readonly #home: string;
  readonly #isolatedHomeDir: string | undefined;
  readonly #baseEnv: NodeJS.ProcessEnv;
  readonly #ripgrepAvailable: () => Promise<boolean>;
  readonly #ripgrepPath: () => string;
  readonly openPty?: (options: SandboxPtyOptions) => Promise<SandboxPty>;

  constructor(
    input: AcquireSandboxInput,
    hostOptions: HostSandboxOptions = {}
  ) {
    const [cwd] = input.projectDirs;
    if (cwd === undefined) {
      throw new Error("A sandbox needs at least one project directory.");
    }
    this.#cwd = cwd;
    const roots = new Set<string>();
    for (const dir of [
      ...input.projectDirs,
      input.sessionDir,
      ...(input.writableDirs ?? []),
      ...(input.readOnlyDirs ?? []),
      ...(input.homeDir === undefined ? [] : [input.homeDir]),
    ]) {
      if (dir.length > 0) {
        roots.add(dir);
      }
    }
    this.#roots = [...roots];
    this.#home = input.homeDir ?? homedir();
    this.#isolatedHomeDir = input.homeDir;
    this.#baseEnv = {
      ...input.env,
      ...(input.homeDir === undefined ? {} : { HOME: input.homeDir }),
    };
    this.#ripgrepAvailable =
      hostOptions.ripgrepAvailable ?? getRipgrepAvailable;
    this.#ripgrepPath = hostOptions.ripgrepPath ?? getRipgrepPath;
    if (hostOptions.spawnPty !== undefined) {
      const spawner = hostOptions.spawnPty;
      this.openPty = async (
        ptyOptions: SandboxPtyOptions
      ): Promise<SandboxPty> => {
        const ptyCwd =
          ptyOptions.cwd === undefined
            ? this.#cwd
            : this.resolvePath(ptyOptions.cwd);
        return await spawner({
          ...ptyOptions,
          cwd: ptyCwd,
          env:
            ptyOptions.env === undefined
              ? this.#baseEnv
              : { ...this.#baseEnv, ...ptyOptions.env },
        });
      };
    }
  }

  #resolveEnv(options: ExecCommonOptions): NodeJS.ProcessEnv {
    return resolveSandboxExecEnv({
      options,
      baseEnv: this.#baseEnv,
      ...(this.#isolatedHomeDir === undefined
        ? {}
        : { isolatedHomeDir: this.#isolatedHomeDir }),
    });
  }

  describe(): SandboxDescription {
    return {
      backend: HOST_BACKEND,
      cwd: this.#cwd,
      roots: this.#roots,
      shells: detectShells(),
    };
  }

  async exec(command: string, options: ExecOptions = {}): Promise<ExecResult> {
    const { file, args } = shellProgramArgv(
      options.shell ?? defaultShellProgram(),
      command
    );

    return await this.execFile(file, args, options);
  }

  async execFile(
    file: string,
    args: readonly string[] = [],
    options: ExecFileOptions = {}
  ): Promise<ExecResult> {
    return await runShell({
      file,
      args: [...args],
      cwd:
        options.cwd === undefined ? this.#cwd : this.resolvePath(options.cwd),
      env: this.#resolveEnv(options),
      ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      onData: (channel, chunk) => {
        options.onData?.(channel, chunk);
      },
    });
  }

  async readFile(path: string): Promise<string> {
    return await readFile(this.resolvePath(path), "utf-8");
  }

  async readFileBuffer(path: string): Promise<Uint8Array> {
    // 复制一份，避免把 Buffer 的共享内存池交出去：调用方读 `.buffer` 时不该
    // 看到邻居文件的字节。
    return new Uint8Array(await readFile(this.resolvePath(path)));
  }

  async writeFile(path: string, content: string | Uint8Array): Promise<void> {
    const absolute = this.resolvePath(path);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, content, "utf-8");
  }

  async stat(path: string): Promise<FileStat> {
    const absolute = this.resolvePath(path);
    const link = await lstat(absolute);
    if (!link.isSymbolicLink()) {
      return {
        isFile: link.isFile(),
        isDirectory: link.isDirectory(),
        isSymbolicLink: false,
        size: link.size,
        mtime: link.mtime,
      };
    }

    // 链接本身存在时不报错，真正关心的是目标；目标没了就只报链接这一层。
    try {
      const target = await stat(absolute);
      return {
        isFile: target.isFile(),
        isDirectory: target.isDirectory(),
        isSymbolicLink: true,
        size: target.size,
        mtime: target.mtime,
      };
    } catch {
      return { isFile: false, isDirectory: false, isSymbolicLink: true };
    }
  }

  async readdir(path: string): Promise<DirEntry[]> {
    const absolute = this.resolvePath(path);
    const dirents = await readdir(absolute, { withFileTypes: true });
    return await Promise.all(
      dirents.map(async (dirent): Promise<DirEntry> => {
        if (!dirent.isSymbolicLink()) {
          return {
            name: dirent.name,
            isFile: dirent.isFile(),
            isDirectory: dirent.isDirectory(),
            isSymbolicLink: false,
          };
        }

        try {
          const target = await stat(join(absolute, dirent.name));
          return {
            name: dirent.name,
            isFile: target.isFile(),
            isDirectory: target.isDirectory(),
            isSymbolicLink: true,
          };
        } catch {
          return {
            name: dirent.name,
            isFile: false,
            isDirectory: false,
            isSymbolicLink: true,
          };
        }
      })
    );
  }

  async exists(path: string, options: ExistsOptions = {}): Promise<boolean> {
    // F_OK 的值为 0，可以当作“不加约束”的底数。
    const readFlag =
      options.readable === true ? constants.R_OK : constants.F_OK;
    const writeFlag =
      options.writable === true ? constants.W_OK : constants.F_OK;
    try {
      await access(
        this.resolvePath(path),
        constants.F_OK | readFlag | writeFlag
      );
      return true;
    } catch {
      return false;
    }
  }

  async mkdir(
    path: string,
    options: { recursive?: boolean } = {}
  ): Promise<void> {
    await mkdir(this.resolvePath(path), {
      recursive: options.recursive === true,
    });
  }

  async rm(
    path: string,
    options: { recursive?: boolean; force?: boolean } = {}
  ): Promise<void> {
    await rm(this.resolvePath(path), {
      recursive: options.recursive === true,
      force: options.force === true,
    });
  }

  resolvePath(path: string): string {
    return resolveSandboxPath(path, { cwd: this.#cwd, home: this.#home });
  }

  async realpath(path: string): Promise<string> {
    return await realpath(this.resolvePath(path));
  }

  async *readByteStream(
    path: string,
    options?: { readonly signal?: AbortSignal }
  ): AsyncIterable<Uint8Array> {
    const absolute = this.resolvePath(path);
    const stream = createReadStream(
      absolute,
      options?.signal === undefined ? undefined : { signal: options.signal }
    );
    try {
      for await (const chunk of stream) {
        yield chunk as Buffer;
      }
    } finally {
      stream.destroy();
    }
  }

  /**
   * 按行流式读文本，避免大文件整份进内存。
   *
   * @param path - 文件路径，相对路径按沙箱 cwd 解析。
   * @yields 每一行的文本，不含行尾。
   */
  async *readTextStream(path: string): AsyncIterable<string> {
    const absolute = this.resolvePath(path);
    const stream = createReadStream(absolute, { encoding: "utf-8" });
    const lines = createInterface({
      crlfDelay: Number.POSITIVE_INFINITY,
      input: stream,
    });
    try {
      for await (const line of lines) {
        yield line;
      }
    } finally {
      lines.close();
      stream.destroy();
    }
  }

  async readHead(path: string, bytes: number): Promise<Uint8Array> {
    const absolute = this.resolvePath(path);
    const handle = await open(absolute, "r");
    try {
      const { size } = await handle.stat();
      const length = Math.max(0, Math.min(bytes, size));
      const buffer = new Uint8Array(length);
      if (length > 0) {
        await handle.read(buffer, 0, length, 0);
      }
      return buffer;
    } finally {
      await handle.close();
    }
  }

  async glob(options: SandboxGlobOptions): Promise<SandboxGlobResult> {
    if (!(await this.#ripgrepAvailable())) {
      return {
        paths: [],
        aborted: false,
        exitCode: null,
        error:
          "Glob needs ripgrep, which cannot run here. Nothing was searched.",
      };
    }

    const searchPath = this.resolvePath(options.path ?? ".");
    let stdout = "";
    let stderr = "";
    const run = await this.execFile(
      this.#ripgrepPath(),
      [
        "--files",
        "--hidden",
        "--glob",
        "!.git/*",
        "--glob",
        options.pattern,
        "--",
        searchPath,
      ],
      {
        cwd: this.#cwd,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        onData: (channel, chunk) => {
          if (channel === "stdout") {
            stdout += chunk.toString();
          } else {
            stderr += chunk.toString();
          }
        },
      }
    );

    if (run.aborted) {
      return { paths: [], aborted: true, exitCode: run.exitCode };
    }
    if (run.exitCode !== null && run.exitCode > 1) {
      const detail = stderr.trim();
      return {
        paths: [],
        aborted: false,
        exitCode: run.exitCode,
        error: `Glob failed (exit ${run.exitCode}): ${detail.length > 0 ? detail : "unknown error"}`,
      };
    }

    const paths = stdout
      .split(/\r?\n/)
      .filter((line) => line.length > 0)
      .map((line) => line.replaceAll("\\", "/"));

    return {
      paths,
      aborted: false,
      exitCode: run.exitCode,
    };
  }

  async grep(options: SandboxGrepOptions): Promise<SandboxGrepResult> {
    if (!(await this.#ripgrepAvailable())) {
      return {
        output: "",
        aborted: false,
        exitCode: null,
        error:
          "Grep needs ripgrep, which cannot run here. Nothing was searched.",
      };
    }

    const searchPath = this.resolvePath(options.path ?? ".");
    const args: string[] = [
      "--line-number",
      "--color=never",
      "--hidden",
      "--glob",
      "!.git/*",
    ];
    if (options.ignoreCase === true) {
      args.push("--ignore-case");
    }
    if (options.literal === true) {
      args.push("--fixed-strings");
    }
    if (options.glob !== undefined) {
      args.push("--glob", options.glob);
    }
    if (options.context !== undefined && options.context > 0) {
      args.push("--context", String(options.context));
    }
    if (options.limit !== undefined && options.limit > 0) {
      args.push("--max-count", String(options.limit));
    }
    args.push("--", options.pattern, searchPath);

    let stdout = "";
    let stderr = "";
    const run = await this.execFile(this.#ripgrepPath(), args, {
      cwd: this.#cwd,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      onData: (channel, chunk) => {
        if (channel === "stdout") {
          stdout += chunk.toString();
        } else {
          stderr += chunk.toString();
        }
      },
    });

    if (run.aborted) {
      return { output: "", aborted: true, exitCode: run.exitCode };
    }
    if (run.exitCode !== null && run.exitCode > 1) {
      const detail = stderr.trim();
      return {
        output: "",
        aborted: false,
        exitCode: run.exitCode,
        error: `Grep failed (exit ${run.exitCode}): ${detail.length > 0 ? detail : "unknown error"}`,
      };
    }

    return {
      output: stdout,
      aborted: false,
      exitCode: run.exitCode,
    };
  }
}
