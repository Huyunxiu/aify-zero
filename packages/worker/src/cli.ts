/**
 * Standalone `aify worker` CLI entrypoint.
 *
 * Supports:
 * - `aify worker join <brain-url> <pairing-code> [--name <name>] [--config-dir <dir>] [--no-start]`
 * - `aify worker start [--config-dir <dir>] [--brain-url <url>] [--token <token>]`
 * - `aify worker status [--config-dir <dir>]`
 */
import { realpathSync } from "node:fs";
import { resolve as resolvePath } from "node:path";

import { readWorkerConfig, resolveWorkerConfigPath } from "./config";
import { connectWorker, pairWorker } from "./connector";
import type { WorkerEndpointCandidate } from "./endpoint-router";
import { WORKER_PROTOCOL_VERSION } from "./protocol";

const USAGE = [
  "Usage:",
  "  aify worker join <brain-url> <pairing-code> [--name <name>] [--config-dir <dir>] [--no-start]",
  "  aify worker start [--config-dir <dir>] [--brain-url <url>] [--token <token>]",
  "  aify worker status [--config-dir <dir>]",
  "",
  "Environment:",
  "  AIFY_WORKER_CONFIG_DIR   Override Worker config directory (default: ~/.aify-worker)",
  "  AIFY_BRAIN_URL           Override Brain URL for `worker start`",
  "  AIFY_COMPUTER_TOKEN      Override Computer Token for `worker start`",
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
  let exitCode = 0;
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
    onConnected: (url) => {
      process.stdout.write(
        `[worker] connected to ${url ?? options.brainUrl ?? "brain"} as "${options.name}"\n`
      );
    },
    onDisconnected: ({ code, reason }) => {
      process.stderr.write(
        `[worker] disconnected (code=${String(code)}${reason ? `, reason=${reason}` : ""})\n`
      );
    },
    onRevoked: () => {
      exitCode = 2;
      process.stderr.write(
        "[worker] Computer Token was revoked by the Brain. Re-pair with a new Pairing Code.\n"
      );
    },
    onVersionMismatch: (reason) => {
      exitCode = 3;
      process.stderr.write(
        `[worker] Protocol version mismatch (${reason || "incompatible major version"}). Upgrade the Worker bundle.\n`
      );
    },
  });

  const shutdown = (): void => {
    void handle.stop();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  try {
    await handle.done;
  } finally {
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
  }
  return exitCode;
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

    return await runConnectedLoop({
      brainUrl: paired.brainUrl,
      brainId: paired.brainId,
      brainPublicKey: paired.brainPublicKey,
      endpoints: paired.endpoints,
      computerId: paired.computerId,
      ...(configDir === undefined ? {} : { configDir }),
      token: paired.token,
      name: paired.name,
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
    const name = saved?.name ?? "Remote Computer";
    const endpoints = saved?.endpoints;

    if ((!brainUrl && (!endpoints || endpoints.length === 0)) || !token) {
      process.stderr.write(
        "Worker is not paired. Run `aify worker join <brain-url> <pairing-code>` first.\n"
      );
      return 1;
    }

    return await runConnectedLoop({
      ...(brainUrl === undefined ? {} : { brainUrl }),
      ...(saved?.brainId === undefined ? {} : { brainId: saved.brainId }),
      ...(saved?.brainPublicKey === undefined
        ? {}
        : { brainPublicKey: saved.brainPublicKey }),
      ...(endpoints === undefined ? {} : { endpoints }),
      ...(saved?.computerId === undefined
        ? {}
        : { computerId: saved.computerId }),
      ...(configDir === undefined ? {} : { configDir }),
      token,
      name,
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
