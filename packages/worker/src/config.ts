/**
 * Persistent configuration store for a standalone Worker installation.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** Environment variable overriding the Worker configuration directory. */
export const WORKER_CONFIG_DIR_ENV = "AIFY_WORKER_CONFIG_DIR";

/** Persisted Worker credentials and Brain connection target. */
export interface WorkerConfig {
  readonly brainUrl: string;
  readonly computerId: string;
  readonly token: string;
  readonly name: string;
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

/** Read the persisted Worker configuration, or `null` when not yet paired. */
export async function readWorkerConfig(
  configDir?: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<WorkerConfig | null> {
  const filePath = resolveWorkerConfigPath(configDir, env);
  try {
    const raw = await readFile(filePath, "utf-8");
    const parsed = JSON.parse(raw) as Partial<WorkerConfig>;
    if (
      typeof parsed.brainUrl !== "string" ||
      typeof parsed.computerId !== "string" ||
      typeof parsed.token !== "string" ||
      typeof parsed.name !== "string"
    ) {
      return null;
    }
    return {
      brainUrl: parsed.brainUrl,
      computerId: parsed.computerId,
      token: parsed.token,
      name: parsed.name,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

/** Persist Worker configuration with owner-only file permissions. */
export async function writeWorkerConfig(
  config: WorkerConfig,
  configDir?: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<string> {
  const dir = resolveWorkerConfigDir(configDir, env);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const filePath = join(dir, "config.json");
  await writeFile(filePath, `${JSON.stringify(config, null, 2)}\n`, {
    encoding: "utf-8",
    mode: 0o600,
  });
  return filePath;
}
