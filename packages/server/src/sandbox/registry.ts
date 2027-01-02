import {
  ISOLATION_TIER_RANK,
  ISOLATION_TIERS,
  LOCAL_COMPUTER_ID,
} from "@workspace/agent-client";
import type { BotSandboxConfig, IsolationTier } from "@workspace/agent-client";
import {
  createAppleContainerSandboxAdapter,
  createHostSandboxAdapter,
  createIsolatedSandboxAdapter,
} from "@workspace/sandbox";
import type {
  Sandbox,
  SandboxAdapter,
  SandboxHandle,
  SandboxPtySpawner,
} from "@workspace/sandbox";

import { ApiError } from "../errors";
import type { SandboxHandleStore } from "./handle-store";

const ISOLATION_ENV = "AIFY_SANDBOX_ISOLATION";
const LEGACY_ADAPTER_ENV = "AIFY_SANDBOX_ADAPTER";
const IMAGE_ENV = "AIFY_SANDBOX_IMAGE";
const DEFAULT_TIER: IsolationTier = "direct";

const LEGACY_ADAPTER_TO_TIER: Readonly<Record<string, IsolationTier>> = {
  host: "direct",
  isolated: "os",
  "apple-container": "container",
};

function parseIsolationTier(value: string, source: string): IsolationTier {
  const match = ISOLATION_TIERS.find((tier) => tier === value);
  if (match !== undefined) {
    return match;
  }
  const choices = `Use ${ISOLATION_TIERS.map((tier) => `"${tier}"`).join(", ")}.`;
  throw new Error(`Unknown ${source}: "${value}". ${choices}`);
}

function parseLegacyAdapterEnv(value: string): IsolationTier {
  const mapped = LEGACY_ADAPTER_TO_TIER[value];
  if (mapped !== undefined) {
    return mapped;
  }
  throw new Error(
    `Unknown ${LEGACY_ADAPTER_ENV}: "${value}". Use "host", "isolated", "apple-container".`
  );
}

/**
 * Resolve one Bot's requested Isolation Tier without acquiring a sandbox.
 *
 * Explicit Bot tier takes precedence; `"inherit"` checks `AIFY_SANDBOX_ISOLATION`,
 * then legacy `AIFY_SANDBOX_ADAPTER`, then the target Computer's default tier
 * (defaulting to `"direct"`). Unknown names fail closed (ADR-0008).
 */
export function resolveRequestedIsolationTier(
  sandbox: BotSandboxConfig | undefined,
  env: NodeJS.ProcessEnv,
  computerDefaultTier: IsolationTier = DEFAULT_TIER
): IsolationTier {
  if (sandbox !== undefined && sandbox.isolationTier !== "inherit") {
    return parseIsolationTier(sandbox.isolationTier, "isolation tier");
  }

  const envTier = env[ISOLATION_ENV]?.trim();
  if (envTier !== undefined && envTier.length > 0) {
    return parseIsolationTier(envTier, ISOLATION_ENV);
  }

  const legacyEnv = env[LEGACY_ADAPTER_ENV]?.trim();
  if (legacyEnv !== undefined && legacyEnv.length > 0) {
    return parseLegacyAdapterEnv(legacyEnv);
  }

  return computerDefaultTier;
}

/**
 * Clamp isolation monotonically across parent and target Bots (ADR-0098).
 *
 * Compares abstract tiers (`direct < os < container`). When `targetSupportedTiers`
 * is provided, selects the minimum supported tier at or above the floor, or
 * throws fail-closed if no supported tier meets the parent's isolation level.
 */
export function clampSandbox(
  parent: BotSandboxConfig,
  target: BotSandboxConfig,
  env: NodeJS.ProcessEnv,
  options: {
    readonly parentDefaultTier?: IsolationTier;
    readonly targetDefaultTier?: IsolationTier;
    readonly targetSupportedTiers?: readonly IsolationTier[];
    readonly targetComputerId?: string;
  } = {}
): BotSandboxConfig {
  const parentTier = resolveRequestedIsolationTier(
    parent,
    env,
    options.parentDefaultTier
  );
  const targetTier = resolveRequestedIsolationTier(
    target,
    env,
    options.targetDefaultTier
  );
  const requiredRank = Math.max(
    ISOLATION_TIER_RANK[parentTier],
    ISOLATION_TIER_RANK[targetTier]
  );

  let effectiveTier: IsolationTier =
    ISOLATION_TIER_RANK[parentTier] >= ISOLATION_TIER_RANK[targetTier]
      ? parentTier
      : targetTier;

  if (options.targetSupportedTiers !== undefined) {
    const candidates = options.targetSupportedTiers
      .filter((tier) => ISOLATION_TIER_RANK[tier] >= requiredRank)
      .toSorted(
        (left, right) => ISOLATION_TIER_RANK[left] - ISOLATION_TIER_RANK[right]
      );
    const [chosen] = candidates;
    if (chosen === undefined) {
      const targetId =
        options.targetComputerId ??
        target.defaultComputerId ??
        LOCAL_COMPUTER_ID;
      throw new ApiError("ISOLATION_TIER_UNSUPPORTED", {
        message: `Isolation tier "${effectiveTier}" is not supported on computer "${targetId}".`,
        data: {
          computerId: targetId,
          tier: effectiveTier,
          supported: [...options.targetSupportedTiers],
        },
      });
    }
    effectiveTier = chosen;
  }

  return {
    defaultComputerId: target.defaultComputerId,
    isolationTier: effectiveTier,
    ...(effectiveTier === "container" && target.image !== undefined
      ? { image: target.image }
      : {}),
    isolateHome: target.isolateHome,
  };
}

export type TierAdapterFactory = (image: string | undefined) => SandboxAdapter;

function buildDefaultLocalAdapterFactories(
  spawnPty?: SandboxPtySpawner
): Readonly<Record<IsolationTier, TierAdapterFactory>> {
  return {
    direct: () =>
      createHostSandboxAdapter(spawnPty === undefined ? {} : { spawnPty }),
    os: () =>
      createIsolatedSandboxAdapter(spawnPty === undefined ? {} : { spawnPty }),
    container: (image) => {
      if (process.platform !== "darwin") {
        throw new ApiError("ISOLATION_TIER_UNSUPPORTED", {
          message: `Isolation tier "container" is not supported on platform "${process.platform}".`,
          data: {
            computerId: LOCAL_COMPUTER_ID,
            tier: "container",
            supported: ["direct", "os"],
          },
        });
      }
      return createAppleContainerSandboxAdapter({
        ...(image === undefined ? {} : { image }),
        ...(spawnPty === undefined ? {} : { spawnPty }),
      });
    },
  };
}

interface CachedSandboxLifecycle {
  /** Set to true when `release(sessionId)` cancels this entry while in flight. */
  released: boolean;
  /** Set to true when `clear()` detaches this entry on server shutdown. */
  cleared: boolean;
}

interface CachedSandbox {
  readonly computerId: string;
  readonly configKey: string;
  readonly coreConfigKey: string;
  readonly handle: Promise<SandboxHandle>;
  readonly lifecycle: CachedSandboxLifecycle;
}

export interface AcquireSessionSandboxInput {
  sessionId: string;
  computerId?: string;
  /** Supported Isolation Tiers reported by the target Computer; omitted skips pre-check. */
  supportedIsolationTiers?: readonly IsolationTier[];
  /** Default Isolation Tier configured on the target Computer. */
  computerDefaultIsolationTier?: IsolationTier;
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
  /**
   * Return the currently cached live Sandbox for `sessionId` if present, without
   * rebuilding or invalidating it. When `expected` is provided, returns `undefined`
   * if the cached entry's core target (Computer, Isolation Tier, image, project/session
   * dirs, homeDir, or env) has diverged so the caller re-acquires cleanly.
   */
  getActive(
    sessionId: string,
    expected?: AcquireSessionSandboxInput
  ): Promise<Sandbox | undefined>;
  release(sessionId: string): Promise<void>;
  /** Evict in-memory cached handles for one disconnected Remote Computer without deleting persisted Physical Ids. */
  evictByComputer(computerId: string): void;
  clear(): Promise<void>;
}

export interface SandboxRegistryOptions {
  /** Optional environment table override; defaults to live `process.env` reads. */
  readonly env?: NodeJS.ProcessEnv;
  /** Optional SQLite store for persisting Sandbox Physical Ids across restarts. */
  readonly handleStore?: SandboxHandleStore;
  /** Optional Local Computer PTY spawner injected by the server runtime. */
  readonly spawnPty?: SandboxPtySpawner;
  /** Optional adapter factory overrides (used by tests to inject deterministic container adapters). */
  readonly adapterFactories?: Partial<
    Record<IsolationTier, TierAdapterFactory>
  >;
  /** Optional remote Computer adapter resolver (populated by remote Worker transports in T3/T8). */
  readonly resolveRemoteAdapter?: (
    computerId: string,
    tier: IsolationTier,
    image: string | undefined
  ) => SandboxAdapter | undefined;
}

function buildCoreConfigKey(input: {
  computerId: string;
  isolationTier: IsolationTier;
  image?: string;
  projectDirs: readonly string[];
  sessionDir: string;
  env?: Readonly<Record<string, string>>;
  homeDir?: string;
}): string {
  const sortedEnv = input.env
    ? Object.entries(input.env).toSorted(([a], [b]) => a.localeCompare(b))
    : [];
  return JSON.stringify({
    computerId: input.computerId,
    isolationTier: input.isolationTier,
    image: input.isolationTier === "container" ? input.image : undefined,
    projectDirs: input.projectDirs,
    sessionDir: input.sessionDir,
    env: sortedEnv,
    homeDir: input.homeDir,
  });
}

function buildConfigKey(input: {
  computerId: string;
  isolationTier: IsolationTier;
  image?: string;
  projectDirs: readonly string[];
  sessionDir: string;
  readOnlyDirs?: readonly string[];
  writableDirs?: readonly string[];
  env?: Readonly<Record<string, string>>;
  homeDir?: string;
}): string {
  const sortedWritableDirs = input.writableDirs
    ? [...new Set(input.writableDirs)].toSorted((a, b) => a.localeCompare(b))
    : [];
  return JSON.stringify({
    core: buildCoreConfigKey(input),
    readOnlyDirs: input.readOnlyDirs ?? [],
    writableDirs: sortedWritableDirs,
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
 * Create an instance-scoped sandbox registry holding adapter, per-session handle caches,
 * and optional SQLite Physical Id persistence for restart recovery and Delete Session cleanup.
 */
export function createSandboxRegistry(
  options: SandboxRegistryOptions = {}
): SandboxRegistry {
  const adapters = new Map<string, SandboxAdapter>();
  const sandboxes = new Map<string, CachedSandbox>();
  const { handleStore } = options;
  const factories: Readonly<Record<IsolationTier, TierAdapterFactory>> = {
    ...buildDefaultLocalAdapterFactories(options.spawnPty),
    ...options.adapterFactories,
  };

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
    computerId: string,
    tier: IsolationTier,
    image: string | undefined
  ): SandboxAdapter => {
    if (computerId !== LOCAL_COMPUTER_ID) {
      const remote = options.resolveRemoteAdapter?.(computerId, tier, image);
      if (remote !== undefined) {
        return remote;
      }
      // Fail closed (ADR-0008, ADR-0097): never execute a Remote Computer session on Local Computer.
      throw new ApiError("COMPUTER_UNAVAILABLE", {
        message: `Remote computer "${computerId}" has no active Worker transport.`,
        data: { computerId, status: "offline" },
      });
    }

    const key = tier === "container" ? `${tier}:${image ?? ""}` : tier;
    const cached = adapters.get(key);
    if (cached) {
      return cached;
    }

    const adapter = factories[tier](image);
    adapters.set(key, adapter);
    return adapter;
  };

  const disposePersistedRecord = async (
    computerId: string,
    tier: IsolationTier,
    image: string | undefined,
    physicalId: string
  ): Promise<void> => {
    try {
      const adapter = getAdapter(computerId, tier, image);
      await adapter.disposePhysical?.(physicalId);
    } catch {
      // Best-effort cleanup when disposing an orphaned or replaced physical sandbox.
    }
  };

  return {
    async getActive(
      sessionId: string,
      expected?: AcquireSessionSandboxInput
    ): Promise<Sandbox | undefined> {
      const entry = sandboxes.get(sessionId);
      if (entry === undefined) {
        return undefined;
      }
      if (expected !== undefined) {
        const expectedComputerId = expected.computerId ?? LOCAL_COMPUTER_ID;
        let expectedTier: IsolationTier;
        try {
          expectedTier = resolveRequestedIsolationTier(
            expected.sandbox,
            readEnv(),
            expected.computerDefaultIsolationTier
          );
        } catch {
          return undefined;
        }
        if (
          expected.supportedIsolationTiers !== undefined &&
          !expected.supportedIsolationTiers.includes(expectedTier)
        ) {
          return undefined;
        }
        const expectedImage =
          expectedTier === "container"
            ? resolveContainerImage(expected.sandbox)
            : undefined;
        const expectedCoreKey = buildCoreConfigKey({
          computerId: expectedComputerId,
          isolationTier: expectedTier,
          image: expectedImage,
          projectDirs: expected.projectDirs,
          sessionDir: expected.sessionDir,
          env: expected.env,
          homeDir: expected.homeDir,
        });
        if (entry.coreConfigKey !== expectedCoreKey) {
          return undefined;
        }
      }
      try {
        const handle = await entry.handle;
        if (
          entry.lifecycle.released ||
          entry.lifecycle.cleared ||
          sandboxes.get(sessionId) !== entry
        ) {
          return undefined;
        }
        return handle.sandbox;
      } catch {
        return undefined;
      }
    },

    async release(sessionId: string): Promise<void> {
      const entry = sandboxes.get(sessionId);
      if (entry !== undefined) {
        entry.lifecycle.released = true;
        sandboxes.delete(sessionId);
        await disposeHandle(entry.handle);
      }

      const persisted = handleStore ? await handleStore.get(sessionId) : null;
      if (entry === undefined && persisted !== null) {
        // After a server restart, the handle is not in memory yet; release via adapter directly.
        await disposePersistedRecord(
          persisted.computerId,
          persisted.isolationTier,
          persisted.image,
          persisted.physicalId
        );
      }

      if (handleStore && persisted !== null) {
        await handleStore.delete(sessionId);
      }
    },

    evictByComputer(computerId: string): void {
      for (const [sessionId, entry] of sandboxes.entries()) {
        if (entry.computerId === computerId) {
          entry.lifecycle.cleared = true;
          sandboxes.delete(sessionId);
        }
      }
    },

    async clear(): Promise<void> {
      const entries = [...sandboxes.values()];
      for (const entry of entries) {
        entry.lifecycle.cleared = true;
      }
      sandboxes.clear();
      adapters.clear();
      // Keep handles with a persisted Physical Id alive across server shutdown so restart can reattach.
      await Promise.all(
        entries.map(async (entry) => {
          try {
            const handle = await entry.handle;
            if (handleStore === undefined || handle.physicalId === undefined) {
              await handle.dispose?.();
            }
          } catch {
            // Failed acquisitions have no live handle to dispose.
          }
        })
      );
    },

    async acquire(input: AcquireSessionSandboxInput): Promise<Sandbox> {
      const computerId = input.computerId ?? LOCAL_COMPUTER_ID;
      const isolationTier = resolveRequestedIsolationTier(
        input.sandbox,
        readEnv(),
        input.computerDefaultIsolationTier
      );

      if (
        input.supportedIsolationTiers !== undefined &&
        !input.supportedIsolationTiers.includes(isolationTier)
      ) {
        throw new ApiError("ISOLATION_TIER_UNSUPPORTED", {
          message: `Isolation tier "${isolationTier}" is not supported on computer "${computerId}".`,
          data: {
            computerId,
            tier: isolationTier,
            supported: [...input.supportedIsolationTiers],
          },
        });
      }

      const image =
        isolationTier === "container"
          ? resolveContainerImage(input.sandbox)
          : undefined;

      const coreConfigKey = buildCoreConfigKey({
        computerId,
        isolationTier,
        image,
        projectDirs: input.projectDirs,
        sessionDir: input.sessionDir,
        env: input.env,
        homeDir: input.homeDir,
      });

      const configKey = buildConfigKey({
        computerId,
        isolationTier,
        image,
        projectDirs: input.projectDirs,
        sessionDir: input.sessionDir,
        readOnlyDirs: input.readOnlyDirs,
        writableDirs: input.writableDirs,
        env: input.env,
        homeDir: input.homeDir,
      });

      const existing = sandboxes.get(input.sessionId);
      if (existing !== undefined && existing.configKey === configKey) {
        const handle = await existing.handle;
        return handle.sandbox;
      }

      const adapter = getAdapter(computerId, isolationTier, image);

      // Register the in-flight entry synchronously before any `await` so
      // concurrent `acquire(sameSessionId)` calls share one physical acquisition.
      const invalidatedExisting = existing;
      if (invalidatedExisting !== undefined) {
        invalidatedExisting.lifecycle.released = true;
        sandboxes.delete(input.sessionId);
      }

      const lifecycle: CachedSandboxLifecycle = {
        released: false,
        cleared: false,
      };

      const cached: CachedSandbox = {
        computerId,
        configKey,
        coreConfigKey,
        lifecycle,
        handle: (async (): Promise<SandboxHandle> => {
          if (invalidatedExisting !== undefined) {
            await disposeHandle(invalidatedExisting.handle);
            // The in-memory handle was explicitly destroyed due to config change;
            // drop its SQLite row so we never pass a destroyed Physical Id back to acquire.
            if (handleStore) {
              await handleStore.delete(input.sessionId);
            }
          }

          let physicalIdToReattach: string | undefined;
          if (handleStore && invalidatedExisting === undefined) {
            const persisted = await handleStore.get(input.sessionId);
            if (persisted !== null) {
              const samePhysicalTarget =
                persisted.computerId === computerId &&
                persisted.isolationTier === isolationTier &&
                persisted.adapterName === adapter.name &&
                (persisted.image ?? undefined) === image;

              if (samePhysicalTarget) {
                physicalIdToReattach = persisted.physicalId;
              } else {
                await disposePersistedRecord(
                  persisted.computerId,
                  persisted.isolationTier,
                  persisted.image,
                  persisted.physicalId
                );
                await handleStore.delete(input.sessionId);
              }
            }
          }

          const handle = await adapter.acquire({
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
            ...(physicalIdToReattach === undefined
              ? {}
              : { physicalId: physicalIdToReattach }),
          });

          // If `release()` cancelled this entry mid-flight, skip persistence;
          // `release()` awaits and disposes `cached.handle` once.
          if (lifecycle.released) {
            if (handleStore) {
              await handleStore.delete(input.sessionId);
            }
            return handle;
          }

          if (handleStore) {
            if (handle.physicalId !== undefined) {
              await handleStore.upsert({
                sessionId: input.sessionId,
                computerId,
                isolationTier,
                adapterName: adapter.name,
                physicalId: handle.physicalId,
                ...(image === undefined ? {} : { image }),
              });
            } else if (!lifecycle.cleared) {
              await handleStore.delete(input.sessionId);
            }
          }

          return handle;
        })(),
      };

      sandboxes.set(input.sessionId, cached);
      cached.handle.catch(() => {
        if (sandboxes.get(input.sessionId) === cached) {
          sandboxes.delete(input.sessionId);
        }
      });

      const handle = await cached.handle;
      return handle.sandbox;
    },
  };
}
