import type { ExecCommonOptions } from "./types";

const SAFE_BASE_ENV_KEYS = new Set([
  "COMSPEC",
  "HOME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LOGNAME",
  "NODE_EXTRA_CA_CERTS",
  "PATH",
  "PATHEXT",
  "SHELL",
  "SSL_CERT_DIR",
  "SSL_CERT_FILE",
  "SYSTEMROOT",
  "TEMP",
  "TERM",
  "TMP",
  "TMPDIR",
  "TZ",
  "USER",
  "WINDIR",
]);

function isSafeHostEnvKey(key: string): boolean {
  const upper = key.toUpperCase();
  return SAFE_BASE_ENV_KEYS.has(upper) || upper.startsWith("LC_");
}

export interface CleanExecEnvOptions {
  readonly hostEnv?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly overrides?: NodeJS.ProcessEnv;
}

/**
 * Build a scrubbed subprocess environment containing only safe OS base
 * variables, an optional isolated `HOME`, and explicit per-call overrides.
 */
export function buildCleanExecEnv(
  options: CleanExecEnvOptions = {}
): NodeJS.ProcessEnv {
  const source = options.hostEnv ?? process.env;
  const result: NodeJS.ProcessEnv = {};

  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && isSafeHostEnvKey(key)) {
      result[key] = value;
    }
  }

  if (options.homeDir !== undefined) {
    result.HOME = options.homeDir;
  }

  if (options.overrides !== undefined) {
    for (const [key, value] of Object.entries(options.overrides)) {
      if (value !== undefined) {
        result[key] = value;
      }
    }
  }

  return result;
}

/**
 * Resolve subprocess environment for host-backed Sandbox adapters in either
 * `"clean"` (scrubbed OS base allowlist) or `"inherit"` mode.
 */
export function resolveSandboxExecEnv(input: {
  readonly options: ExecCommonOptions;
  readonly baseEnv: NodeJS.ProcessEnv;
  readonly isolatedHomeDir?: string;
}): NodeJS.ProcessEnv {
  if (input.options.envMode === "clean") {
    return buildCleanExecEnv({
      ...(input.isolatedHomeDir === undefined
        ? {}
        : { homeDir: input.isolatedHomeDir }),
      ...(input.options.env === undefined
        ? {}
        : { overrides: input.options.env }),
    });
  }
  return { ...process.env, ...input.baseEnv, ...input.options.env };
}
