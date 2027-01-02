/**
 * 沙箱是工具读写文件和运行命令的那个运行环境。它可能是本机，也可能是容器或
 * 远端机器；工具只认这一个面，看不出区别。
 */

/**
 * 沙箱能跑的 shell 方言。
 *
 * `cmd` 只在 Windows 上出现，没有对应工具：它是 `exec` 省略方言时的兜底。
 * 一个方言缺哪种，对应的工具就不注册。
 */
export type ShellKind = "bash" | "powershell" | "cmd";

/** 沙箱对模型的自我描述。`Environment` 提示从它取值，不写死宿主路径。 */
export interface SandboxDescription {
  /** 具体机制的名字：`host`、`seatbelt`、`bwrap`，或某个远端适配器自己的名字。 */
  readonly backend: string;
  /** 相对路径的基准目录。 */
  readonly cwd: string;
  /** 沙箱能碰到的根目录，`cwd` 通常在第一项。 */
  readonly roots: readonly string[];
  /**
   * 这个沙箱能跑的 shell 方言。空数组表示只能读写文件。没有对应工具的方言
   * （Windows 的 `cmd`）也在里面：它描述能力，不描述模型的工具箱。
   */
  readonly shells: readonly ShellKind[];
  /**
   * 给模型看的一句话，说明这个环境的约束。省略时不渲染——本机直跑没有值得
   * 提前告诉模型的限制，加进去只会让系统提示变长。
   */
  readonly note?: string;
}

/**
 * Environment inheritance mode for a sandbox command.
 *
 * `inherit` preserves the adapter's default environment (host `process.env`
 * plus sandbox base `env`). `clean` strips the host environment to a small OS
 * allowlist and omits sandbox base `env`, passing only explicit per-call `env`.
 */
export type ExecEnvMode = "inherit" | "clean";

export interface ExecCommonOptions {
  /** Working directory for the command; defaults to `describe().cwd`. */
  cwd?: string;
  /** Environment overrides applied on top of the selected environment mode. */
  env?: NodeJS.ProcessEnv;
  /** Environment isolation mode; defaults to `"inherit"`. */
  envMode?: ExecEnvMode;
  /** Optional stdin payload written and closed before waiting for exit. */
  stdin?: string | Uint8Array;
  /** Deadline in milliseconds. Sets `timedOut: true` when reached. */
  timeoutMs?: number;
  /** Caller cancellation signal. Sets `aborted: true` without rejecting. */
  signal?: AbortSignal;
  /** Incremental output callback. */
  onData?: (channel: "stdout" | "stderr", chunk: Buffer) => void;
}

export interface ExecOptions extends ExecCommonOptions {
  /** Shell dialect; defaults to the adapter's default shell. */
  shell?: ShellKind;
}

/** Options for direct argv execution (`execFile`), which never invokes a shell. */
export type ExecFileOptions = ExecCommonOptions;

/**
 * 一次命令的结局。
 *
 * 命令跑完就是结果，非零退出码、超时、取消都用字段表达，不抛；只有进程起不来
 * （可执行文件或目录不存在、权限不足）才 reject。
 */
export interface ExecResult {
  /** 被信号终止时是 `null`，信号名在 `signal`。 */
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  aborted: boolean;
  durationMs: number;
}

/** 目录项。`isSymbolicLink` 为 true 时其余两项描述链接目标，除非目标是坏的。 */
export interface DirEntry {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
  isSymbolicLink: boolean;
}

/**
 * 文件元数据。适配器拿不到的字段必须省略，不许填占位值——`stat` 给出的类型
 * 决定工具的分支，编造的值会把文件读坏。
 */
export interface FileStat {
  isFile: boolean;
  isDirectory: boolean;
  isSymbolicLink?: boolean;
  size?: number;
  mtime?: Date;
}

export interface ExistsOptions {
  /** 还要可读（`R_OK`）。 */
  readable?: boolean;
  /** 还要可写（`W_OK`）。 */
  writable?: boolean;
}

export interface Sandbox {
  /** 当前环境的描述；远端适配器可能在启动后才有真值。 */
  describe(): SandboxDescription;

  /** 跑一条命令。 */
  exec(command: string, options?: ExecOptions): Promise<ExecResult>;

  /** Run an executable directly with explicit argv, bypassing any shell. */
  execFile(
    file: string,
    args?: readonly string[],
    options?: ExecFileOptions
  ): Promise<ExecResult>;

  /** 按 UTF-8 读整个文本文件。 */
  readFile(path: string): Promise<string>;

  /** 读整个文件的字节。 */
  readFileBuffer(path: string): Promise<Uint8Array>;

  /** 写整个文件，父目录不存在时创建。 */
  writeFile(path: string, content: string | Uint8Array): Promise<void>;

  /** 文件元数据。路径不存在时 reject。 */
  stat(path: string): Promise<FileStat>;

  /** 列目录，顺序由适配器决定，调用方自己排。 */
  readdir(path: string): Promise<DirEntry[]>;

  /**
   * 路径是否存在。这个动词永不抛：不存在、读不了、权限不足都返回 `false`，
   * 调用方用 `stat` 区分原因。
   */
  exists(path: string, options?: ExistsOptions): Promise<boolean>;

  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;

  rm(
    path: string,
    options?: { recursive?: boolean; force?: boolean }
  ): Promise<void>;

  /**
   * 把路径归一化：相对路径按 `cwd` 解析，`~`、`@` 前缀和 `file://` 都接受。
   * 文件动词内部已经解析过一次，这个方法给需要绝对路径的调用方用。
   */
  resolvePath(path: string): string;

  /**
   * Optional capability: resolve symlinks and return the canonical absolute path.
   * Rejects when the path or its symlink target does not exist.
   */
  realpath?(path: string): Promise<string>;

  /**
   * Optional capability: stream raw bytes of a file in chunks.
   * Callers fall back to `readFileBuffer` when omitted.
   */
  readByteStream?(
    path: string,
    options?: { readonly signal?: AbortSignal }
  ): AsyncIterable<Uint8Array>;

  /**
   * 可选能力：按行流式读文本。大文件的按行读取靠它避免整份进内存；没有这个
   * 能力时，调用方退到 `readFile` 再切行。
   */
  readTextStream?(path: string): AsyncIterable<string>;

  /**
   * 可选能力：只读文件开头的若干字节，用来嗅探类型。没有时调用方退到
   * `readFileBuffer` 再截断。
   */
  readHead?(path: string, bytes: number): Promise<Uint8Array>;

  /** Optional capability: search for file paths matching a glob pattern inside the sandbox. */
  glob?(options: SandboxGlobOptions): Promise<SandboxGlobResult>;

  /** Optional capability: search file contents inside the sandbox. */
  grep?(options: SandboxGrepOptions): Promise<SandboxGrepResult>;

  /** Optional capability: open an interactive terminal PTY on this sandbox's Computer. */
  openPty?(options: SandboxPtyOptions): Promise<SandboxPty>;
}

/** Options for native sandbox file glob search. */
export interface SandboxGlobOptions {
  readonly pattern: string;
  /** Directory to search in; defaults to `describe().cwd`. */
  readonly path?: string;
  /** Maximum number of results requested by the caller. */
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

/** Result of a native sandbox file glob search. */
export interface SandboxGlobResult {
  readonly paths: readonly string[];
  readonly aborted: boolean;
  readonly exitCode: number | null;
  /** Present when the search could not execute (for example, ripgrep is unavailable). */
  readonly error?: string;
}

/** Options for native sandbox content search. */
export interface SandboxGrepOptions {
  readonly pattern: string;
  /** File or directory to search in; defaults to `describe().cwd`. */
  readonly path?: string;
  readonly glob?: string;
  readonly ignoreCase?: boolean;
  readonly literal?: boolean;
  readonly context?: number;
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

/** Result of a native sandbox content search. */
export interface SandboxGrepResult {
  /** Raw formatted match output (`path:line:text` and optional context lines). */
  readonly output: string;
  readonly aborted: boolean;
  readonly exitCode: number | null;
  /** Present when the search could not execute (for example, ripgrep is unavailable). */
  readonly error?: string;
}

/** Subscription handle returned by a sandbox PTY event registration. */
export interface SandboxPtySubscription {
  dispose(): void;
}

/** An interactive PTY session running on a Computer. */
export interface SandboxPty {
  readonly pid: number;
  write(data: Uint8Array): void;
  resize(cols: number, rows: number): void;
  pause(): void;
  resume(): void;
  kill(): void;
  onData(listener: (data: Buffer) => void): SandboxPtySubscription;
  onExit(
    listener: (event: { exitCode: number }) => void
  ): SandboxPtySubscription;
}

/** Options for opening an interactive terminal PTY on a Computer. */
export interface SandboxPtyOptions {
  readonly cols: number;
  readonly rows: number;
  readonly cwd?: string;
  readonly shell?: string;
  readonly args?: readonly string[];
  readonly env?: NodeJS.ProcessEnv;
}

/** Factory injected by the Local Computer runtime to spawn host PTYs. */
export type SandboxPtySpawner = (
  options: SandboxPtyOptions & { readonly cwd: string }
) => SandboxPty | Promise<SandboxPty>;

/** Result of validating a candidate Project directory on a target Computer. */
export interface ValidateDirResult {
  readonly valid: boolean;
  /** Normalized absolute path in the target Computer's native path syntax. */
  readonly normalizedPath?: string;
  /** Whether the path currently exists on the target Computer. */
  readonly exists?: boolean;
  /** Whether the path is a directory when it exists. */
  readonly isDirectory?: boolean;
  /** Human-readable rejection reason when `valid` is false. */
  readonly reason?: string;
}

/** 取沙箱时的输入。会话身份、目录和上一次的物理 id 都在这里。 */
export interface AcquireSandboxInput {
  /** 沙箱 id：一个会话一个，由宿主分配。 */
  readonly id: string;
  /** 至少一项的项目目录，第一项是相对路径的基准。 */
  readonly projectDirs: readonly string[];
  /** 会话私有目录，存临时文件。 */
  readonly sessionDir: string;
  /** Read-only directories visible to tools and commands (for example Bot skills). */
  readonly readOnlyDirs?: readonly string[];
  /** Additional writable directories outside projectDirs (for example `${PLUGIN_DATA}`). */
  readonly writableDirs?: readonly string[];
  /** Base environment overrides applied to shell commands unless overridden per call. */
  readonly env?: Readonly<Record<string, string>>;
  /** Isolated home directory overriding `HOME` and `~` resolution. */
  readonly homeDir?: string;
  /** 上一次回报的物理 id。有了就尝试回到同一个环境，没有就是新建。 */
  readonly physicalId?: string;
}

export interface SandboxHandle {
  readonly sandbox: Sandbox;
  /**
   * 适配器那一侧的真实资源标识，用来下次重连同一个环境。本机适配器没有这个
   * 值，宿主因此不需要为它写库。
   */
  readonly physicalId?: string;
  /**
   * 释放适配器那一侧的真实资源：容器、远端实例。
   *
   * 可选：本机与原生隔离适配器不持有需要释放的东西，有它就说明「这个环境会
   * 留下东西」。实现必须容忍重复调用。
   */
  dispose?(): Promise<void>;
}

/** 把一个会话映射到某个环境的代码。一个适配器对应一种环境。 */
export interface SandboxAdapter {
  /**
   * 适配器名字，给宿主选择和日志用。按平台挑机制的适配器（例如原生隔离）在这里
   * 报 `isolated`，具体机制写在 `describe().backend`。
   */
  readonly name: string;

  /**
   * 取这个会话的沙箱。
   *
   * 有 `physicalId` 时先尝试重连；重连失败或没有 id 时新建。返回值里的
   * `physicalId` 覆盖输入，宿主据此更新持久化的标识。
   */
  acquire(input: AcquireSandboxInput): Promise<SandboxHandle>;

  /**
   * Optional cleanup by persisted Physical Id (used when releasing a deleted session
   * whose sandbox was created before a server restart and is not currently in memory).
   */
  disposePhysical?(physicalId: string): Promise<void>;
}
