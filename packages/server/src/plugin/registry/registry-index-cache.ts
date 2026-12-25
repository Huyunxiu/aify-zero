import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { ApiError } from "../../errors";

/** Default local index cache TTL (5 minutes). */
export const DEFAULT_REGISTRY_CACHE_TTL_MS = 5 * 60 * 1000;

interface CacheEnvelope<T> {
  readonly schemaVersion: 1;
  readonly key: string;
  readonly cachedAt: number;
  readonly data: T;
}

export type CacheLookupResult<T> =
  | { readonly state: "fresh"; readonly data: T; readonly cachedAt: number }
  | { readonly state: "stale"; readonly data: T; readonly cachedAt: number }
  | { readonly state: "miss" };

export interface RegistryIndexCache {
  get<T>(key: string, ttlMs?: number): CacheLookupResult<T>;
  set(key: string, data: unknown): number;
  clear(key?: string): void;
  getOrFetch<T>(options: {
    readonly key: string;
    readonly namespace: string;
    readonly ttlMs?: number;
    readonly offlineOnly?: boolean;
    readonly refreshCache?: boolean;
    readonly fetcher: () => Promise<T>;
  }): Promise<{
    readonly data: T;
    readonly cachedAt: number;
    readonly stale: boolean;
  }>;
}

export interface CreateRegistryIndexCacheOptions {
  readonly cacheDir: string;
  readonly now?: () => number;
  readonly defaultTtlMs?: number;
}

function keyToFilename(key: string): string {
  const hash = createHash("sha256").update(key).digest("hex");
  return `${hash}.json`;
}

/** Disk-backed short-TTL index cache allowing offline browsing of Registry indexes. */
export function createRegistryIndexCache(
  options: CreateRegistryIndexCacheOptions
): RegistryIndexCache {
  const now = options.now ?? (() => Date.now());
  const defaultTtlMs = options.defaultTtlMs ?? DEFAULT_REGISTRY_CACHE_TTL_MS;

  const entryPath = (key: string): string =>
    path.join(options.cacheDir, keyToFilename(key));

  const get = <T>(key: string, ttlMs = defaultTtlMs): CacheLookupResult<T> => {
    const filePath = entryPath(key);
    if (!existsSync(filePath)) {
      return { state: "miss" };
    }
    try {
      const raw = JSON.parse(readFileSync(filePath, "utf-8")) as Partial<
        CacheEnvelope<T>
      >;
      if (
        raw.schemaVersion !== 1 ||
        typeof raw.cachedAt !== "number" ||
        raw.data === undefined
      ) {
        return { state: "miss" };
      }
      const age = now() - raw.cachedAt;
      if (age <= ttlMs) {
        return { state: "fresh", data: raw.data, cachedAt: raw.cachedAt };
      }
      return { state: "stale", data: raw.data, cachedAt: raw.cachedAt };
    } catch {
      return { state: "miss" };
    }
  };

  const set = (key: string, data: unknown): number => {
    mkdirSync(options.cacheDir, { recursive: true });
    const cachedAt = now();
    const envelope: CacheEnvelope<unknown> = {
      schemaVersion: 1,
      key,
      cachedAt,
      data,
    };
    const target = entryPath(key);
    const tmp = `${target}.${randomUUID()}.tmp`;
    writeFileSync(tmp, JSON.stringify(envelope), "utf-8");
    renameSync(tmp, target);
    return cachedAt;
  };

  const clear = (key?: string): void => {
    if (key !== undefined) {
      rmSync(entryPath(key), { force: true });
      return;
    }
    if (existsSync(options.cacheDir)) {
      rmSync(options.cacheDir, { recursive: true, force: true });
    }
  };

  const getOrFetch = async <T>(params: {
    readonly key: string;
    readonly namespace: string;
    readonly ttlMs?: number;
    readonly offlineOnly?: boolean;
    readonly refreshCache?: boolean;
    readonly fetcher: () => Promise<T>;
  }): Promise<{
    readonly data: T;
    readonly cachedAt: number;
    readonly stale: boolean;
  }> => {
    const cached = get<T>(params.key, params.ttlMs);

    if (!params.refreshCache && cached.state === "fresh") {
      return { data: cached.data, cachedAt: cached.cachedAt, stale: false };
    }

    if (params.offlineOnly) {
      if (cached.state === "fresh" || cached.state === "stale") {
        return {
          data: cached.data,
          cachedAt: cached.cachedAt,
          stale: cached.state === "stale",
        };
      }
      throw new ApiError("REGISTRY_UNAVAILABLE", {
        data: {
          namespace: params.namespace,
          reason: "Offline mode requested and no cached index exists.",
        },
      });
    }

    try {
      const data = await params.fetcher();
      const cachedAt = set(params.key, data);
      return { data, cachedAt, stale: false };
    } catch (error) {
      if (cached.state === "fresh" || cached.state === "stale") {
        return { data: cached.data, cachedAt: cached.cachedAt, stale: true };
      }
      if (error instanceof ApiError) {
        throw error;
      }
      throw new ApiError("REGISTRY_UNAVAILABLE", {
        data: {
          namespace: params.namespace,
          reason: error instanceof Error ? error.message : String(error),
        },
        cause: error,
      });
    }
  };

  return {
    get,
    set,
    clear,
    getOrFetch,
  };
}
