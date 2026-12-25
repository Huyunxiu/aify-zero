import { BOT_SANDBOX_ADAPTERS } from "@workspace/agent-client";
import type { BotSandboxConfig } from "@workspace/agent-client";
import {
  APPLE_CONTAINER_ADAPTER,
  createAppleContainerSandboxAdapter,
  createHostSandboxAdapter,
  createIsolatedSandboxAdapter,
} from "@workspace/sandbox";
import type {
  Sandbox,
  SandboxAdapter,
  SandboxHandle,
} from "@workspace/sandbox";

const ADAPTER_ENV = "AIFY_SANDBOX_ADAPTER";
const IMAGE_ENV = "AIFY_SANDBOX_IMAGE";
const DEFAULT_ADAPTER = "host";

type EffectiveAdapter = Exclude<
  (typeof BOT_SANDBOX_ADAPTERS)[number],
  "inherit"
>;

const EFFECTIVE_ADAPTERS = BOT_SANDBOX_ADAPTERS.filter(
  (adapter): adapter is EffectiveAdapter => adapter !== "inherit"
);

const ADAPTER_RANK: Record<EffectiveAdapter, number> = {
  host: 0,
  isolated: 1,
  [APPLE_CONTAINER_ADAPTER]: 2,
};

function knownAdapter(name: string, fromEnv: boolean): EffectiveAdapter {
  const match = EFFECTIVE_ADAPTERS.find((adapter) => adapter === name);
  if (match !== undefined) {
    return match;
  }
  const choices = `Use ${EFFECTIVE_ADAPTERS.map((adapter) => `"${adapter}"`).join(", ")}.`;
  throw new Error(
    fromEnv
      ? `Unknown ${ADAPTER_ENV}: "${name}". ${choices}`
      : `Unknown sandbox adapter: "${name}". ${choices}`
  );
}

/**
 * Resolve one Bot's effective adapter without acquiring a sandbox.
 *
 * `inherit` follows the runtime environment table. Unknown names fail as
 * ADR-0008 requires; this function never degrades to `host`.
 */
function effectiveAdapter(
  sandbox: BotSandboxConfig | undefined,
  env: NodeJS.ProcessEnv
): EffectiveAdapter {
  if (sandbox !== undefined && sandbox.adapter !== "inherit") {
    return knownAdapter(sandbox.adapter, false);
  }
  const name = (env[ADAPTER_ENV] ?? DEFAULT_ADAPTER).trim() || DEFAULT_ADAPTER;
  return knownAdapter(name, true);
}

/**
 * The stricter of two isolation levels, with the target Bot's container facts.
 *
 * Delegating can keep the parent's isolation or tighten it, never loosen it.
 */
export function clampSandbox(
  parent: BotSandboxConfig,
  target: BotSandboxConfig,
  env: NodeJS.ProcessEnv
): BotSandboxConfig {
  const parentAdapter = effectiveAdapter(parent, env);
  const targetAdapter = effectiveAdapter(target, env);
  const adapter =
    ADAPTER_RANK[parentAdapter] >= ADAPTER_RANK[targetAdapter]
      ? parentAdapter
      : targetAdapter;

  return {
    adapter,
    ...(adapter === APPLE_CONTAINER_ADAPTER && target.image !== undefined
      ? { image: target.image }
      : {}),
    isolateHome: target.isolateHome,
  };
}

const ADAPTER_FACTORIES: Record<
  EffectiveAdapter,
  (image: string | undefined) => SandboxAdapter
> = {
  host: () => createHostSandboxAdapter(),
  isolated: () => createIsolatedSandboxAdapter(),
  [APPLE_CONTAINER_ADAPTER]: (image) =>
    createAppleContainerSandboxAdapter(image === undefined ? {} : { image }),
};

interface CachedSandbox {
  readonly configKey: string;
  readonly handle: Promise<SandboxHandle>;
}

export interface AcquireSessionSandboxInput {
  sessionId: string;
  projectDirs: readonly string[];
  sessionDir: string;
  sandbox?: BotSandboxConfig;
  readOnlyDirs?: readonly string[];
  writableDirs?: readonly string[];
  env?: Readonly<Record<string, string>>;
  homeDir?: string;
}

export interface SandboxRegistry {
  acquire(input: AcquireSessionSandboxInput): Promise<Sandbox>;
  release(sessionId: string): Promise<void>;
  clear(): Promise<void>;
}

export interface SandboxRegistryOptions {
  /** Optional environment table override; defaults to live `process.env` reads. */
  readonly env?: NodeJS.ProcessEnv;
}

function buildConfigKey(input: {
  adapterName: string;
  image?: string;
  projectDirs: readonly string[];
  sessionDir: string;
  readOnlyDirs?: readonly string[];
  writableDirs?: readonly string[];
  env?: Readonly<Record<string, string>>;
  homeDir?: string;
}): string {
  const sortedEnv = input.env
    ? Object.entries(input.env).toSorted(([a], [b]) => a.localeCompare(b))
    : [];
  const sortedWritableDirs = input.writableDirs
    ? [...new Set(input.writableDirs)].toSorted((a, b) => a.localeCompare(b))
    : [];
  return JSON.stringify({
    adapterName: input.adapterName,
    image:
      input.adapterName === APPLE_CONTAINER_ADAPTER ? input.image : undefined,
    projectDirs: input.projectDirs,
    sessionDir: input.sessionDir,
    readOnlyDirs: input.readOnlyDirs ?? [],
    writableDirs: sortedWritableDirs,
    env: sortedEnv,
    homeDir: input.homeDir,
  });
}

async function disposeHandle(entry: Promise<SandboxHandle>): Promise<void> {
  try {
    const handle = await entry;
    await handle.dispose?.();
  } catch {
    // Failed acquisitions have no live handle to dispose.
  }
}

/**
 * Create an instance-scoped sandbox registry holding adapter and per-session handle caches.
 *
 * Replaces module-level caches so separate server runtimes isolate and dispose their own handles.
 */
export function createSandboxRegistry(
  options: SandboxRegistryOptions = {}
): SandboxRegistry {
  const adapters = new Map<string, SandboxAdapter>();
  const sandboxes = new Map<string, CachedSandbox>();

  const readEnv = (): NodeJS.ProcessEnv => options.env ?? process.env;

  const resolveContainerImage = (
    sandbox?: BotSandboxConfig
  ): string | undefined => {
    const botImage = sandbox?.image?.trim();
    if (botImage && botImage.length > 0) {
      return botImage;
    }
    const envImage = readEnv()[IMAGE_ENV]?.trim();
    return envImage && envImage.length > 0 ? envImage : undefined;
  };

  const getAdapter = (
    name: EffectiveAdapter,
    image: string | undefined
  ): SandboxAdapter => {
    const key =
      name === APPLE_CONTAINER_ADAPTER ? `${name}:${image ?? ""}` : name;
    const cached = adapters.get(key);
    if (cached) {
      return cached;
    }

    const adapter = ADAPTER_FACTORIES[name](image);
    adapters.set(key, adapter);
    return adapter;
  };

  return {
    async release(sessionId: string): Promise<void> {
      const entry = sandboxes.get(sessionId);
      if (entry === undefined) {
        return;
      }

      sandboxes.delete(sessionId);
      await disposeHandle(entry.handle);
    },

    async clear(): Promise<void> {
      const entries = [...sandboxes.values()].map((entry) => entry.handle);
      sandboxes.clear();
      adapters.clear();
      await Promise.all(entries.map(disposeHandle));
    },

    async acquire(input: AcquireSessionSandboxInput): Promise<Sandbox> {
      const adapterName = effectiveAdapter(input.sandbox, readEnv());
      const image =
        adapterName === APPLE_CONTAINER_ADAPTER
          ? resolveContainerImage(input.sandbox)
          : undefined;

      const configKey = buildConfigKey({
        adapterName,
        image,
        projectDirs: input.projectDirs,
        sessionDir: input.sessionDir,
        readOnlyDirs: input.readOnlyDirs,
        writableDirs: input.writableDirs,
        env: input.env,
        homeDir: input.homeDir,
      });

      const existing = sandboxes.get(input.sessionId);
      if (existing !== undefined) {
        if (existing.configKey === configKey) {
          const handle = await existing.handle;
          return handle.sandbox;
        }

        sandboxes.delete(input.sessionId);
        await disposeHandle(existing.handle);
      }

      const adapter = getAdapter(adapterName, image);
      const pending = adapter.acquire({
        id: input.sessionId,
        projectDirs: input.projectDirs,
        sessionDir: input.sessionDir,
        ...(input.readOnlyDirs === undefined
          ? {}
          : { readOnlyDirs: input.readOnlyDirs }),
        ...(input.writableDirs === undefined
          ? {}
          : { writableDirs: input.writableDirs }),
        ...(input.env === undefined ? {} : { env: input.env }),
        ...(input.homeDir === undefined ? {} : { homeDir: input.homeDir }),
      });

      const cached: CachedSandbox = { configKey, handle: pending };
      sandboxes.set(input.sessionId, cached);
      pending.catch(() => {
        if (sandboxes.get(input.sessionId) === cached) {
          sandboxes.delete(input.sessionId);
        }
      });

      const handle = await pending;
      return handle.sandbox;
    },
  };
}
