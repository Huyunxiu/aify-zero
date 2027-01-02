/**
 * Persistent configuration store (`WorkerConfig v2`) for a standalone Worker installation.
 */
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import {
  normalizeWorkerEndpoints,
  parseWorkerEndpointCandidates,
} from "./endpoint-router";
import type { WorkerEndpointCandidate } from "./endpoint-router";

/** Environment variable overriding the Worker configuration directory. */
export const WORKER_CONFIG_DIR_ENV = "AIFY_WORKER_CONFIG_DIR";

/** Persisted Worker v2 credentials, permanent Brain identity, and multi-route endpoints. */
export interface WorkerConfig {
  readonly version: 2;
  readonly brainId: string;
  readonly brainPublicKey: string;
  readonly endpoints: readonly WorkerEndpointCandidate[];
  readonly computerId: string;
  readonly token: string;
  readonly name: string;
  /** Last known working Brain origin (kept alongside `endpoints[]` for status/fallback). */
  readonly brainUrl: string;
}

/** Resolve the directory holding `config.json` for a standalone Worker. */
export function resolveWorkerConfigDir(
  override?: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const explicit = override?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return explicit;
  }
  const fromEnv = env[WORKER_CONFIG_DIR_ENV]?.trim();
  if (fromEnv !== undefined && fromEnv.length > 0) {
    return fromEnv;
  }
  return join(homedir(), ".aify-worker");
}

/** Resolve the `config.json` file path inside the Worker config directory. */
export function resolveWorkerConfigPath(
  override?: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  return join(resolveWorkerConfigDir(override, env), "config.json");
}

/**
 * Read the persisted Worker configuration, or `null` when not yet paired.
 *
 * Transparently upgrades legacy v1 `{ brainUrl, computerId, token, name }`
 * files in memory to the v2 multi-route structure.
 */
export async function readWorkerConfig(
  configDir?: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<WorkerConfig | null> {
  const filePath = resolveWorkerConfigPath(configDir, env);
  try {
    const raw = await readFile(filePath, "utf-8");
    const parsed = JSON.parse(raw) as Partial<WorkerConfig>;
    if (
      typeof parsed.computerId !== "string" ||
      typeof parsed.token !== "string" ||
      typeof parsed.name !== "string"
    ) {
      return null;
    }

    const fallbackUrl =
      typeof parsed.brainUrl === "string" && parsed.brainUrl.trim().length > 0
        ? parsed.brainUrl.trim()
        : undefined;
    const endpoints = normalizeWorkerEndpoints(
      parseWorkerEndpointCandidates(parsed.endpoints),
      fallbackUrl
    );
    const primaryUrl = fallbackUrl ?? endpoints[0]?.url;
    if (primaryUrl === undefined) {
      return null;
    }

    return {
      version: 2,
      brainId: typeof parsed.brainId === "string" ? parsed.brainId : "",
      brainPublicKey:
        typeof parsed.brainPublicKey === "string" ? parsed.brainPublicKey : "",
      endpoints,
      computerId: parsed.computerId,
      token: parsed.token,
      name: parsed.name,
      brainUrl: primaryUrl,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

/** Atomically persist `WorkerConfig v2` with owner-only file permissions (`0o600`). */
export async function writeWorkerConfig(
  config: WorkerConfig,
  configDir?: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<string> {
  const dir = resolveWorkerConfigDir(configDir, env);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const filePath = join(dir, "config.json");
  const normalized: WorkerConfig = {
    version: 2,
    brainId: config.brainId,
    brainPublicKey: config.brainPublicKey,
    endpoints: normalizeWorkerEndpoints(config.endpoints, config.brainUrl),
    computerId: config.computerId,
    token: config.token,
    name: config.name,
    brainUrl: config.brainUrl,
  };
  const tempPath = `${filePath}.tmp.${String(process.pid)}.${randomBytes(6).toString("hex")}`;
  await writeFile(tempPath, `${JSON.stringify(normalized, null, 2)}\n`, {
    encoding: "utf-8",
    mode: 0o600,
  });
  await chmod(tempPath, 0o600);
  await rename(tempPath, filePath);
  await chmod(filePath, 0o600);
  return filePath;
}
