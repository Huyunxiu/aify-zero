/**
 * Unified `BrainAccessService`: single authority for permanent Brain Identity,
 * non-lying Reachable Endpoints, Access Mode, LAN fixed-port configuration,
 * mDNS lifecycle coordination, and Pairing / Sign-in Link origin resolution.
 */
import os from "node:os";

import { formatOrigin } from "@workspace/shared/api-endpoint";
import { ENDPOINT_KIND_PRIORITY } from "@workspace/shared/brain-access";
import type {
  AccessMode,
  BrainAccessSnapshot,
  NetworkAccessConfig,
  ReachableEndpoint,
} from "@workspace/shared/brain-access";
import {
  DEFAULT_API_HOST,
  DEFAULT_API_PORT,
} from "@workspace/shared/constants";
import {
  resolvePublicOrigin,
  resolveWebOrigin,
} from "@workspace/shared/web-origin";
import type { EnvTable } from "@workspace/shared/web-origin";
import {
  inferWorkerEndpointKind,
  WORKER_ENDPOINT_PRIORITY,
  WORKER_PROTOCOL_VERSION,
} from "@workspace/worker";
import type {
  WorkerBrainEndpointsPayload,
  WorkerEndpointCandidate,
} from "@workspace/worker";

import { resolveWebAppOrigin } from "../login-link";
import { loadOrCreateBrainIdentity } from "./brain-identity";
import type { BrainIdentity } from "./brain-identity";
import {
  DEFAULT_NETWORK_ACCESS_CONFIG,
  findAvailableFixedPort,
  mergeNetworkAccessConfig,
  readNetworkAccessConfig,
  writeNetworkAccessConfig,
} from "./network-access";
import type { NetworkAccessPatch } from "./network-access";
import { discoverLocalNetworkInterfaces } from "./network-interfaces";
import type { DiscoveredInterface } from "./network-interfaces";
import { detectTailscaleServeOrigins } from "./tailscale";

export interface BrainListenState {
  readonly host: string;
  readonly port: number;
  readonly lanActive: boolean;
  readonly lanPort: number | null;
  readonly mdnsActive: boolean;
  readonly explicitWildcardHost: boolean;
}

/**
 * Runtime listener hook registered by `serve.ts` so toggling LAN access or
 * mDNS via the API rebinds/starts/stops listeners live without restarting.
 */
export interface BrainLanController {
  applyConfig(config: NetworkAccessConfig): Promise<{
    readonly config: NetworkAccessConfig;
    readonly listenState: BrainListenState;
  }>;
  stop(): Promise<void>;
}

export interface BrainAccessServiceDeps {
  readonly identityPath: string;
  readonly networkAccessPath: string;
  readonly env?: EnvTable;
  /** Injectable NIC discovery for deterministic tests. */
  readonly discoverInterfaces?: () => readonly DiscoveredInterface[];
  /** Injectable read-only `tailscale serve` probe for deterministic tests. */
  readonly detectTailscaleServe?: (
    ports: readonly number[]
  ) => Promise<readonly string[]>;
  /** Injectable fixed-port probe for deterministic tests. */
  readonly probePort?: (host: string, port: number) => Promise<boolean>;
  /** Reserved T10 hook reporting whether a configured Blind Relay is currently connected. */
  readonly isRelayConnected?: (relayId: string) => boolean;
  /** Callback fired whenever effective Brain endpoints change (used to push updates to Workers). */
  readonly onEndpointsChanged?: (
    payload: WorkerBrainEndpointsPayload
  ) => void | Promise<void>;
}

const TAILSCALE_CACHE_TTL_MS = 10_000;

function isWildcardHost(host: string): boolean {
  const normalized = host.trim();
  return (
    normalized === "0.0.0.0" || normalized === "::" || normalized === "[::]"
  );
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return (
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "localhost"
  );
}

function isHttpOrigin(url: string): boolean {
  return url.startsWith("http://") || url.startsWith("https://");
}

/** Compute the default human-readable Brain name for mDNS TXT records. */
const getBrainDisplayName = (): string => os.hostname();

/**
 * Create the authoritative `BrainAccessService` for one server runtime.
 */
export function createBrainAccessService(deps: BrainAccessServiceDeps) {
  const env = deps.env ?? process.env;
  const discoverInterfaces =
    deps.discoverInterfaces ?? (() => discoverLocalNetworkInterfaces());
  const detectTailscaleServe =
    deps.detectTailscaleServe ??
    ((ports: readonly number[]) => detectTailscaleServeOrigins(ports));

  let identityPromise: Promise<BrainIdentity> | undefined;
  let configPromise: Promise<NetworkAccessConfig> | undefined;
  let cachedConfig: NetworkAccessConfig | undefined;
  let lanController: BrainLanController | undefined;
  let mutationQueue: Promise<void> = Promise.resolve();
  let tailscaleCache:
    | {
        readonly portsKey: string;
        readonly expiresAt: number;
        readonly origins: readonly string[];
      }
    | undefined;

  let listenState: BrainListenState = {
    host: DEFAULT_API_HOST,
    port: DEFAULT_API_PORT,
    lanActive: false,
    lanPort: null,
    mdnsActive: false,
    explicitWildcardHost: false,
  };

  const enqueueMutation = async <T>(fn: () => Promise<T>): Promise<T> => {
    const run = mutationQueue.then(fn, fn);
    mutationQueue = run.then(
      () => undefined,
      () => undefined
    );
    return await run;
  };

  const getIdentity = (): Promise<BrainIdentity> => {
    identityPromise ??= loadOrCreateBrainIdentity(deps.identityPath);
    return identityPromise;
  };

  const getConfig = async (): Promise<NetworkAccessConfig> => {
    if (cachedConfig !== undefined) {
      return cachedConfig;
    }
    configPromise ??= readNetworkAccessConfig(deps.networkAccessPath).then(
      (loaded) => {
        cachedConfig = loaded;
        return loaded;
      }
    );
    return await configPromise;
  };

  const init = async (): Promise<{
    readonly identity: BrainIdentity;
    readonly config: NetworkAccessConfig;
  }> => {
    const [identity, config] = await Promise.all([getIdentity(), getConfig()]);
    return { identity, config };
  };

  const setListenState = (next: Partial<BrainListenState>): void => {
    listenState = {
      ...listenState,
      ...next,
    };
    // Port changes invalidate cached Tailscale Serve matches.
    tailscaleCache = undefined;
  };

  const getListenState = (): BrainListenState => listenState;

  const setLanController = (
    controller: BrainLanController | undefined
  ): void => {
    lanController = controller;
  };

  const getTailscaleServeOrigins = async (
    ports: readonly number[]
  ): Promise<readonly string[]> => {
    const uniquePorts = [...new Set(ports.filter((p) => p > 0))].toSorted(
      (a, b) => a - b
    );
    if (uniquePorts.length === 0) {
      return [];
    }
    const portsKey = uniquePorts.join(",");
    const now = Date.now();
    if (
      tailscaleCache !== undefined &&
      tailscaleCache.portsKey === portsKey &&
      tailscaleCache.expiresAt > now
    ) {
      return tailscaleCache.origins;
    }
    const origins = await detectTailscaleServe(uniquePorts).catch(() => []);
    tailscaleCache = {
      portsKey,
      expiresAt: now + TAILSCALE_CACHE_TTL_MS,
      origins,
    };
    return origins;
  };

  const buildSnapshot = async (): Promise<BrainAccessSnapshot> => {
    const [identity, config] = await Promise.all([getIdentity(), getConfig()]);
    const envPublicOrigin = resolvePublicOrigin(env) ?? null;

    const activeLocalPorts = [
      listenState.port,
      ...(listenState.lanPort !== null ? [listenState.lanPort] : []),
    ].filter((p) => p > 0);
    const tailscaleServeOrigins =
      await getTailscaleServeOrigins(activeLocalPorts);

    const isWildcardListening =
      listenState.lanActive ||
      listenState.explicitWildcardHost ||
      isWildcardHost(listenState.host);
    const exactBoundHost =
      !isWildcardListening && !isLoopbackHost(listenState.host)
        ? listenState.host
        : null;
    const isExternallyListening =
      isWildcardListening || exactBoundHost !== null;
    const externalPort =
      listenState.lanPort ??
      (isExternallyListening && listenState.port > 0
        ? listenState.port
        : (config.fixedPort ??
          (listenState.port > 0 ? listenState.port : DEFAULT_API_PORT)));

    const endpoints: ReachableEndpoint[] = [];
    const seenUrls = new Set<string>();

    const pushEndpoint = (endpoint: ReachableEndpoint): void => {
      if (seenUrls.has(endpoint.url)) {
        return;
      }
      seenUrls.add(endpoint.url);
      endpoints.push(endpoint);
    };

    // 1. Highest-authority override: `AIFY_PUBLIC_ORIGIN` environment variable.
    if (envPublicOrigin !== null) {
      pushEndpoint({
        id: "env:public",
        kind: "public",
        url: envPublicOrigin,
        label: "AIFY_PUBLIC_ORIGIN",
        priority: ENDPOINT_KIND_PRIORITY.public,
        reachable: true,
        source: "env",
      });
    }

    // 2. Operator-saved custom public origin in `network-access.json`.
    if (config.customPublicOrigin !== null) {
      pushEndpoint({
        id: "custom:public",
        kind: "public",
        url: config.customPublicOrigin,
        label: "Custom public origin",
        priority: ENDPOINT_KIND_PRIORITY.public,
        reachable: true,
        source: "custom",
      });
    }

    // 3. Read-only detected `tailscale serve` HTTPS proxies targeting our local port.
    for (const origin of tailscaleServeOrigins) {
      pushEndpoint({
        id: `tailscale-serve:${origin}`,
        kind: "tailnet",
        url: origin,
        label: `Tailscale Serve (${new URL(origin).host})`,
        priority: ENDPOINT_KIND_PRIORITY.tailnet,
        reachable: true,
        source: "tailscale_serve",
      });
    }

    // 4. Local LAN and Tailnet IP interfaces — reachability is strictly
    //    `actual listen scope ∩ candidate network path` (never lie on loopback).
    const discovered = discoverInterfaces();
    for (const iface of discovered) {
      const url = formatOrigin(iface.address, externalPort);
      const reachable =
        externalPort > 0 &&
        (isWildcardListening || exactBoundHost === iface.address);
      pushEndpoint({
        id: `${iface.kind}:${iface.interfaceName}:${iface.address}`,
        kind: iface.kind,
        url,
        label: iface.label,
        priority: ENDPOINT_KIND_PRIORITY[iface.kind],
        reachable,
        ...(reachable ? {} : { unavailableReason: "loopback_only" as const }),
        source: iface.kind === "tailnet" ? "tailnet_ip" : "lan_interface",
        interfaceName: iface.interfaceName,
      });
    }

    // 5. Reserved Blind Relay endpoints (T10 activates live relay connectivity).
    for (const relay of config.relays) {
      if (!relay.enabled) {
        continue;
      }
      const connected = deps.isRelayConnected?.(relay.id) ?? false;
      pushEndpoint({
        id: `relay:${relay.id}`,
        kind: "relay",
        url: relay.url,
        label: relay.label?.trim() || `Blind Relay (${relay.id})`,
        priority: ENDPOINT_KIND_PRIORITY.relay,
        reachable: connected,
        ...(connected
          ? {}
          : { unavailableReason: "relay_disconnected" as const }),
        source: "relay",
      });
    }

    // 6. Local loopback endpoint (always reachable from this machine only).
    const loopbackPort =
      listenState.port > 0 ? listenState.port : DEFAULT_API_PORT;
    pushEndpoint({
      id: "loopback:127.0.0.1",
      kind: "loopback",
      url: formatOrigin(DEFAULT_API_HOST, loopbackPort),
      label: `Localhost (127.0.0.1:${String(loopbackPort)})`,
      priority: ENDPOINT_KIND_PRIORITY.loopback,
      reachable: true,
      source: "loopback",
    });

    // Pick the single recommended external endpoint strictly from `reachable: true`
    // non-loopback entries: env > custom > tailscale_serve > lan > tailnet_ip > relay.
    const recommendedEndpoint =
      endpoints.find((e) => e.reachable && e.source === "env") ??
      endpoints.find((e) => e.reachable && e.source === "custom") ??
      endpoints.find((e) => e.reachable && e.source === "tailscale_serve") ??
      endpoints.find((e) => e.reachable && e.kind === "lan") ??
      endpoints.find((e) => e.reachable && e.kind === "tailnet") ??
      endpoints.find((e) => e.reachable && e.kind === "relay") ??
      null;

    const accessMode: AccessMode =
      envPublicOrigin !== null ||
      config.customPublicOrigin !== null ||
      tailscaleServeOrigins.length > 0
        ? "public"
        : isExternallyListening
          ? "lan"
          : "loopback_only";

    return {
      brainId: identity.brainId,
      ed25519PublicKey: identity.ed25519.publicKey,
      x25519PublicKey: identity.x25519.publicKey,
      protocolVersion: WORKER_PROTOCOL_VERSION,
      accessMode,
      listenHost: listenState.host,
      listenPort: listenState.port,
      lanAccessEnabled: config.lanAccessEnabled,
      fixedPort: config.fixedPort,
      mdnsEnabled: config.mdnsEnabled,
      mdnsActive: listenState.mdnsActive,
      customPublicOrigin: config.customPublicOrigin,
      envPublicOrigin,
      relays: [...config.relays],
      endpoints,
      recommendedEndpoint,
      hasExternalReachableEndpoint: recommendedEndpoint !== null,
    };
  };

  /**
   * Build the ordered candidate endpoint list delivered to Workers on pairing,
   * `worker.hello`, and runtime network changes.
   */
  const getWorkerEndpointsPayload = async (
    extraOrigin?: string
  ): Promise<WorkerBrainEndpointsPayload> => {
    const snapshot = await buildSnapshot();
    const candidates: WorkerEndpointCandidate[] = [];
    const seen = new Set<string>();

    for (const ep of snapshot.endpoints) {
      if (!ep.reachable || ep.kind === "loopback") {
        continue;
      }
      if (!seen.has(ep.url)) {
        seen.add(ep.url);
        candidates.push({
          kind: ep.kind,
          url: ep.url,
          priority: ep.priority,
          label: ep.label,
        });
      }
    }

    if (extraOrigin !== undefined && extraOrigin.trim().length > 0) {
      const normalized = extraOrigin.trim().replace(/\/+$/u, "");
      if (!seen.has(normalized)) {
        const kind = inferWorkerEndpointKind(normalized);
        seen.add(normalized);
        candidates.push({
          kind,
          url: normalized,
          priority: WORKER_ENDPOINT_PRIORITY[kind],
        });
      }
    }

    // Fallback to loopback only when no external endpoints exist (e.g., local-only testing).
    if (candidates.length === 0) {
      const loopback = snapshot.endpoints.find((ep) => ep.kind === "loopback");
      if (loopback !== undefined) {
        candidates.push({
          kind: "loopback",
          url: loopback.url,
          priority: loopback.priority,
          label: loopback.label,
        });
      }
    }

    return {
      brainId: snapshot.brainId,
      brainPublicKey: snapshot.ed25519PublicKey,
      endpoints: candidates,
    };
  };

  /** Persist network access changes, rebind live listeners if attached, and push endpoints to Workers. */
  const updateConfig = async (
    patch: NetworkAccessPatch
  ): Promise<BrainAccessSnapshot> =>
    await enqueueMutation(async () => {
      const current = await getConfig();
      let next = mergeNetworkAccessConfig(current, patch);

      if (lanController !== undefined) {
        const applied = await lanController.applyConfig(next);
        next = applied.config;
        ({ listenState } = applied);
        tailscaleCache = undefined;
      } else if (next.lanAccessEnabled) {
        const lockedPort =
          next.fixedPort ??
          (await findAvailableFixedPort({
            preferredPort: DEFAULT_API_PORT,
            host: "0.0.0.0",
            ...(deps.probePort === undefined
              ? {}
              : { probePort: deps.probePort }),
          }));
        next = mergeNetworkAccessConfig(next, { fixedPort: lockedPort });
        listenState = {
          ...listenState,
          lanActive: true,
          lanPort: lockedPort,
        };
        tailscaleCache = undefined;
      } else {
        listenState = {
          ...listenState,
          lanActive: false,
          lanPort: null,
          mdnsActive: false,
        };
        tailscaleCache = undefined;
      }

      const persisted = await writeNetworkAccessConfig(
        deps.networkAccessPath,
        next
      );
      cachedConfig = persisted;
      configPromise = Promise.resolve(persisted);

      if (deps.onEndpointsChanged !== undefined) {
        const payload = await getWorkerEndpointsPayload();
        await deps.onEndpointsChanged(payload);
      }

      return await buildSnapshot();
    });

  const pickRecommendedHttpOrigin = (
    snapshot: BrainAccessSnapshot
  ): string | null => {
    if (
      snapshot.recommendedEndpoint !== null &&
      isHttpOrigin(snapshot.recommendedEndpoint.url)
    ) {
      return snapshot.recommendedEndpoint.url;
    }
    const fallbackHttp = snapshot.endpoints.find(
      (ep) => ep.reachable && ep.kind !== "loopback" && isHttpOrigin(ep.url)
    );
    return fallbackHttp?.url ?? null;
  };

  /** Resolve the authoritative origin for Remote Computer pairing commands. */
  const resolvePairingOrigin = async (
    requestOrigin: string,
    snapshot?: BrainAccessSnapshot
  ): Promise<string> => {
    const current = snapshot ?? (await buildSnapshot());
    return pickRecommendedHttpOrigin(current) ?? requestOrigin;
  };

  /**
   * Resolve the authoritative web origin for Sign-in Links.
   *
   * Uses the same recommended reachable endpoint as Remote Computer pairing
   * whenever an external HTTP(S) endpoint is reachable, and respects explicit
   * `AIFY_WEB_ORIGIN` or local Vite dev server during loopback development.
   */
  const resolveSignInWebOrigin = async (
    requestOrigin: string
  ): Promise<string> => {
    const configuredWebOrigin = resolveWebOrigin(env);
    if (configuredWebOrigin !== undefined) {
      return configuredWebOrigin;
    }
    const snapshot = await buildSnapshot();
    const httpOrigin = pickRecommendedHttpOrigin(snapshot);
    if (httpOrigin !== null) {
      return httpOrigin;
    }
    return await resolveWebAppOrigin(requestOrigin, env);
  };

  /** Resolve the origin embedded inside `install.sh` / `install.ps1` scripts. */
  const resolveScriptOrigin = async (requestUrl: string): Promise<string> => {
    const envPublic = resolvePublicOrigin(env);
    if (envPublic !== undefined) {
      return envPublic;
    }
    const config = await getConfig();
    if (config.customPublicOrigin !== null) {
      return config.customPublicOrigin;
    }
    return new URL(requestUrl).origin;
  };

  /** Persist a startup-allocated fixedPort through `BrainAccessService` so cached config stays authoritative. */
  const lockStartupFixedPort = async (
    port: number
  ): Promise<NetworkAccessConfig> =>
    await enqueueMutation(async () => {
      const current = await getConfig();
      if (current.fixedPort === port) {
        return current;
      }
      const persisted = await writeNetworkAccessConfig(
        deps.networkAccessPath,
        mergeNetworkAccessConfig(current, { fixedPort: port })
      );
      cachedConfig = persisted;
      configPromise = Promise.resolve(persisted);
      return persisted;
    });

  const stop = async (): Promise<void> => {
    await enqueueMutation(async () => {
      await lanController?.stop();
    });
  };

  return {
    init,
    getIdentity,
    getConfig,
    updateConfig,
    getSnapshot: buildSnapshot,
    getWorkerEndpointsPayload,
    getListenState,
    setListenState,
    setLanController,
    lockStartupFixedPort,
    resolvePairingOrigin,
    resolveSignInWebOrigin,
    resolveScriptOrigin,
    getBrainDisplayName,
    stop,
    /** Expose default config constant for diagnostics and tests. */
    defaultConfig: DEFAULT_NETWORK_ACCESS_CONFIG,
  };
}

export type BrainAccessService = ReturnType<typeof createBrainAccessService>;
