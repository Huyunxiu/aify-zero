/**
 * Standalone `aify worker` CLI entrypoint.
 *
 * Supports:
 * - `aify worker join <brain-url> <pairing-code> [--name <name>] [--config-dir <dir>] [--no-start] [--no-watchdog]`
 * - `aify worker start [--config-dir <dir>] [--brain-url <url>] [--token <token>] [--no-watchdog] [--update-interval-ms <ms>]`
 * - `aify worker status [--config-dir <dir>]`
 */
import { realpathSync } from "node:fs";
import { resolve as resolvePath } from "node:path";

import { readWorkerConfig, resolveWorkerConfigPath } from "./config";
import { connectWorker, pairWorker } from "./connector";
import type { WorkerEndpointCandidate } from "./endpoint-router";
import { WORKER_PROTOCOL_VERSION } from "./protocol";
import type { WorkerUpdateResult } from "./protocol";
import {
  computeFileSha256,
  DEFAULT_WATCHDOG_POLL_INTERVAL_MS,
  EXIT_CODE_REVOKED,
  EXIT_CODE_UPDATE_READY,
  EXIT_CODE_VERSION_MISMATCH,
  startWorkerWatchdog,
  WORKER_BUNDLE_SHA256_ENV,
  WORKER_CHILD_ENV,
  WORKER_UPDATE_INTERVAL_ENV,
  WORKER_WATCHDOG_ENV,
} from "./watchdog";
import type {
  ChildToWatchdogMessage,
  WatchdogToChildMessage,
} from "./watchdog";

const USAGE = [
  "Usage:",
  "  aify worker join <brain-url> <pairing-code> [--name <name>] [--config-dir <dir>] [--no-start] [--no-watchdog]",
  "  aify worker start [--config-dir <dir>] [--brain-url <url>] [--token <token>] [--no-watchdog] [--update-interval-ms <ms>]",
  "  aify worker status [--config-dir <dir>]",
  "",
  "Environment:",
  "  AIFY_WORKER_CONFIG_DIR         Override Worker config directory (default: ~/.aify-worker)",
  "  AIFY_BRAIN_URL                 Override Brain URL for `worker start`",
  "  AIFY_COMPUTER_TOKEN            Override Computer Token for `worker start`",
  "  AIFY_WORKER_UPDATE_INTERVAL_MS Watchdog bundle update poll interval in ms",
].join("\n");

interface ParsedArgs {
  readonly positionals: string[];
  readonly flags: Record<string, string | boolean>;
}

function parseCliArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (
      arg === "--no-start" ||
      arg === "--no-watchdog" ||
      arg === "--help" ||
      arg === "-h" ||
      arg === "--version" ||
      arg === "-v"
    ) {
      flags[arg] = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq > 0) {
        flags[arg.slice(0, eq)] = arg.slice(eq + 1);
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags[arg] = next;
          i++;
        } else {
          flags[arg] = true;
        }
      }
      continue;
    }
    positionals.push(arg);
  }
  return { positionals, flags };
}

function stringFlag(
  flags: Record<string, string | boolean>,
  key: string
): string | undefined {
  const value = flags[key];
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

function numberFlag(
  flags: Record<string, string | boolean>,
  key: string,
  envKey?: string
): number | undefined {
  const raw =
    stringFlag(flags, key) ?? (envKey ? process.env[envKey] : undefined);
  if (raw === undefined) {
    return undefined;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function isDrainMessage(value: unknown): value is WatchdogToChildMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { type?: unknown }).type === "drain_for_update"
  );
}

function resolveRunnableBundlePath(explicitBundlePath?: string): string | null {
  if (explicitBundlePath !== undefined) {
    return resolvePath(explicitBundlePath);
  }
  const currentFile = import.meta.filename;
  if (currentFile.endsWith(".mjs") || currentFile.endsWith(".js")) {
    try {
      return realpathSync(currentFile);
    } catch {
      return resolvePath(currentFile);
    }
  }
  return null;
}

async function runConnectedLoop(options: {
  readonly brainUrl?: string;
  readonly brainId?: string;
  readonly brainPublicKey?: string;
  readonly endpoints?: readonly WorkerEndpointCandidate[];
  readonly computerId?: string;
  readonly configDir?: string;
  readonly token: string;
  readonly name: string;
}): Promise<number> {
  // Scrub the secret Computer Token from process.env before any agent command
  // or PTY can inherit it via default envMode="inherit".
  delete process.env.AIFY_COMPUTER_TOKEN;

  const watchdogManaged =
    process.env[WORKER_WATCHDOG_ENV] === "1" &&
    typeof process.send === "function";
  let bundleSha256 = process.env[WORKER_BUNDLE_SHA256_ENV]?.trim();
  if (!bundleSha256) {
    const bundlePath = resolveRunnableBundlePath();
    if (bundlePath !== null) {
      bundleSha256 = await computeFileSha256(bundlePath).catch(() => undefined);
    }
  }

  let exitCode = 0;
  let drainingForUpdate = false;

  const handle = connectWorker({
    ...(options.brainUrl === undefined ? {} : { brainUrl: options.brainUrl }),
    ...(options.brainId === undefined ? {} : { brainId: options.brainId }),
    ...(options.brainPublicKey === undefined
      ? {}
      : { brainPublicKey: options.brainPublicKey }),
    ...(options.endpoints === undefined
      ? {}
      : { endpoints: options.endpoints }),
    ...(options.computerId === undefined
      ? {}
      : { computerId: options.computerId }),
    ...(options.configDir === undefined
      ? {}
      : { configDir: options.configDir }),
    token: options.token,
    name: options.name,
    workerOptions: {
      ...(bundleSha256 ? { bundleSha256 } : {}),
      supportsSelfUpdate: watchdogManaged,
      ...(watchdogManaged
        ? {
            onUpdateRequested: ({
              targetSha256,
              activeExecCount,
            }): WorkerUpdateResult => {
              const msg: ChildToWatchdogMessage = {
                type: "update_requested",
                ...(targetSha256 === undefined ? {} : { targetSha256 }),
              };
              process.send?.(msg);
              return {
                accepted: true,
                activeExecCount,
              };
            },
          }
        : {}),
    },
    onConnected: (url) => {
      process.stdout.write(
        `[worker] connected to ${url ?? options.brainUrl ?? "brain"} as "${options.name}"\n`
      );
    },
    onDisconnected: ({ code, reason }) => {
      if (!drainingForUpdate) {
        process.stderr.write(
          `[worker] disconnected (code=${String(code)}${reason ? `, reason=${reason}` : ""})\n`
        );
      }
    },
    onRevoked: () => {
      exitCode = EXIT_CODE_REVOKED;
      process.stderr.write(
        "[worker] Computer Token was revoked by the Brain. Re-pair with a new Pairing Code.\n"
      );
    },
    onVersionMismatch: (reason) => {
      exitCode = EXIT_CODE_VERSION_MISMATCH;
      process.stderr.write(
        `[worker] Protocol version mismatch (${reason || "incompatible major version"}). Upgrade the Worker bundle.\n`
      );
    },
  });

  const onParentMessage = (message: unknown): void => {
    if (!isDrainMessage(message) || drainingForUpdate) {
      return;
    }
    drainingForUpdate = true;
    exitCode = EXIT_CODE_UPDATE_READY;
    process.stderr.write(
      `[worker] update ready (${message.targetSha256.slice(0, 12)}); draining ${String(handle.runtime.activeExecCount)} active command(s)\n`
    );
    void handle.drainAndStop();
  };

  const shutdown = (): void => {
    void handle.stop();
  };

  process.on("message", onParentMessage);
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  try {
    await handle.done;
  } finally {
    process.off("message", onParentMessage);
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
  }
  return exitCode;
}

async function runSupervisedOrDirect(options: {
  readonly brainUrl?: string;
  readonly brainId?: string;
  readonly brainPublicKey?: string;
  readonly endpoints?: readonly WorkerEndpointCandidate[];
  readonly computerId?: string;
  readonly configDir?: string;
  readonly token: string;
  readonly name: string;
  readonly flags: Record<string, string | boolean>;
}): Promise<number> {
  const isChild = process.env[WORKER_CHILD_ENV] === "1";
  const disableWatchdog = options.flags["--no-watchdog"] === true;
  const bundlePath = resolveRunnableBundlePath(
    stringFlag(options.flags, "--bundle-path")
  );

  const connectedOptions = {
    ...(options.brainUrl === undefined ? {} : { brainUrl: options.brainUrl }),
    ...(options.brainId === undefined ? {} : { brainId: options.brainId }),
    ...(options.brainPublicKey === undefined
      ? {}
      : { brainPublicKey: options.brainPublicKey }),
    ...(options.endpoints === undefined
      ? {}
      : { endpoints: options.endpoints }),
    ...(options.computerId === undefined
      ? {}
      : { computerId: options.computerId }),
    ...(options.configDir === undefined
      ? {}
      : { configDir: options.configDir }),
    token: options.token,
    name: options.name,
  };
  const watchdogBrainUrl = options.brainUrl ?? options.endpoints?.[0]?.url;

  if (
    isChild ||
    disableWatchdog ||
    bundlePath === null ||
    watchdogBrainUrl === undefined
  ) {
    return await runConnectedLoop(connectedOptions);
  }

  const pollIntervalMs =
    numberFlag(
      options.flags,
      "--update-interval-ms",
      WORKER_UPDATE_INTERVAL_ENV
    ) ?? DEFAULT_WATCHDOG_POLL_INTERVAL_MS;

  const childArgs = [
    "worker",
    "start",
    ...(options.configDir === undefined
      ? []
      : ["--config-dir", options.configDir]),
    ...(options.brainUrl === undefined
      ? []
      : ["--brain-url", options.brainUrl]),
  ];

  const watchdog = startWorkerWatchdog({
    brainUrl: watchdogBrainUrl,
    bundlePath,
    childArgs,
    env: {
      ...process.env,
      AIFY_COMPUTER_TOKEN: options.token,
    },
    pollIntervalMs,
  });

  const shutdown = (): void => {
    void watchdog.stop();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  try {
    return await watchdog.done;
  } finally {
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
  }
}

/** Run the `aify worker` CLI with explicit argv and return a process exit code. */
export async function runWorkerCli(argv: readonly string[]): Promise<number> {
  const { positionals, flags } = parseCliArgs(argv);

  if (flags["--version"] === true || flags["-v"] === true) {
    process.stdout.write(
      `aify-worker protocol-v${String(WORKER_PROTOCOL_VERSION)}\n`
    );
    return 0;
  }

  if (
    flags["--help"] === true ||
    flags["-h"] === true ||
    positionals.length === 0
  ) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  // Accept both `aify worker <subcommand>` and direct `worker.mjs <subcommand>`.
  const args = positionals[0] === "worker" ? positionals.slice(1) : positionals;
  const [subcommand, brainUrlArg, pairingCodeArg] = args;
  const configDir = stringFlag(flags, "--config-dir");

  if (subcommand === "join") {
    const brainUrl = brainUrlArg;
    const pairingCode = pairingCodeArg;
    if (brainUrl === undefined || pairingCode === undefined) {
      process.stderr.write(
        "Missing required arguments: aify worker join <brain-url> <pairing-code>\n"
      );
      return 1;
    }
    const name = stringFlag(flags, "--name");
    const paired = await pairWorker({
      brainUrl,
      pairingCode,
      ...(name === undefined ? {} : { name }),
      ...(configDir === undefined ? {} : { configDir }),
    });
    process.stdout.write(
      `[worker] paired computer "${paired.name}" (${paired.computerId}) with ${paired.brainUrl}\n`
    );

    if (flags["--no-start"] === true) {
      return 0;
    }

    return await runSupervisedOrDirect({
      brainUrl: paired.brainUrl,
      brainId: paired.brainId,
      brainPublicKey: paired.brainPublicKey,
      endpoints: paired.endpoints,
      computerId: paired.computerId,
      ...(configDir === undefined ? {} : { configDir }),
      token: paired.token,
      name: paired.name,
      flags,
    });
  }

  if (subcommand === "start") {
    const saved = await readWorkerConfig(configDir);
    const brainUrl =
      stringFlag(flags, "--brain-url") ??
      process.env.AIFY_BRAIN_URL?.trim() ??
      saved?.brainUrl;
    const token =
      stringFlag(flags, "--token") ??
      process.env.AIFY_COMPUTER_TOKEN?.trim() ??
      saved?.token;
    delete process.env.AIFY_COMPUTER_TOKEN;
    const name = saved?.name ?? "Remote Computer";
    const endpoints = saved?.endpoints;

    if ((!brainUrl && (!endpoints || endpoints.length === 0)) || !token) {
      process.stderr.write(
        "Worker is not paired. Run `aify worker join <brain-url> <pairing-code>` first.\n"
      );
      return 1;
    }

    return await runSupervisedOrDirect({
      ...(brainUrl === undefined ? {} : { brainUrl }),
      ...(saved?.brainId === undefined ? {} : { brainId: saved.brainId }),
      ...(saved?.brainPublicKey === undefined
        ? {}
        : { brainPublicKey: saved.brainPublicKey }),
      ...(endpoints === undefined ? {} : { endpoints }),
      ...(saved?.computerId === undefined
        ? {}
        : { computerId: saved.computerId }),
      token,
      name,
      ...(configDir === undefined ? {} : { configDir }),
      flags,
    });
  }

  if (subcommand === "status") {
    const configPath = resolveWorkerConfigPath(configDir);
    const saved = await readWorkerConfig(configDir);
    if (saved === null) {
      process.stdout.write(`Not paired (${configPath}).\n`);
      return 0;
    }
    const routeSummary = saved.endpoints
      .map((ep) => `${ep.kind}:${ep.url}`)
      .join(", ");
    process.stdout.write(
      `Paired: computerId=${saved.computerId} name="${saved.name}" brainId=${saved.brainId || "unknown"} brainUrl=${saved.brainUrl} endpoints=[${routeSummary}]\n`
    );
    return 0;
  }

  process.stderr.write(`Unknown subcommand "${subcommand ?? ""}".\n${USAGE}\n`);
  return 1;
}

function isMainEntrypoint(): boolean {
  const [, entry] = process.argv;
  if (entry === undefined || entry.length === 0) {
    return false;
  }
  const currentFile = import.meta.filename;
  try {
    return realpathSync(currentFile) === realpathSync(entry);
  } catch {
    return resolvePath(currentFile) === resolvePath(entry);
  }
}

if (isMainEntrypoint()) {
  runWorkerCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      process.stderr.write(
        `[worker] ${error instanceof Error ? error.message : String(error)}\n`
      );
      process.exitCode = 1;
    });
}
