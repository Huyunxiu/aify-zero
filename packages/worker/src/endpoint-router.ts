/**
 * Multi-route EndpointRouter for Worker and client connections.
 *
 * Probes candidate Brain endpoints concurrently in priority order
 * (`lan > tailnet > public > relay`), verifies `/health.brainId` and an
 * Ed25519 signed challenge when the Brain public key is known, and returns the
 * fastest verified route.
 */
import { createPublicKey, randomBytes, verify } from "node:crypto";

import {
  BRAIN_HEALTH_CHALLENGE_PARAM,
  buildBrainHealthChallengeMessage,
} from "./protocol";

export type WorkerEndpointKind =
  | "lan"
  | "tailnet"
  | "public"
  | "relay"
  | "loopback";

export interface WorkerEndpointCandidate {
  readonly kind: WorkerEndpointKind;
  readonly url: string;
  readonly priority: number;
  readonly label?: string;
}

/** Default numeric priority per route kind (lower value = higher preference). */
export const WORKER_ENDPOINT_PRIORITY: Readonly<
  Record<WorkerEndpointKind, number>
> = {
  lan: 10,
  tailnet: 20,
  public: 30,
  relay: 40,
  loopback: 100,
};

const TIER_RANK: Readonly<Record<WorkerEndpointKind, number>> = {
  lan: 0,
  tailnet: 1,
  public: 2,
  relay: 3,
  loopback: 4,
};

const DEFAULT_PROBE_TIMEOUT_MS = 2000;

function parseIpv4(
  host: string
): readonly [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

/** Infer a route kind from a bare Brain URL when migrating legacy v1 configs. */
export function inferWorkerEndpointKind(rawUrl: string): WorkerEndpointKind {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === "ws:" || parsed.protocol === "wss:") {
      return "relay";
    }
    const host = parsed.hostname.replace(/^\[|\]$/gu, "").toLowerCase();
    if (host === "127.0.0.1" || host === "::1" || host === "localhost") {
      return "loopback";
    }
    if (host.endsWith(".ts.net")) {
      return "tailnet";
    }
    const octets = parseIpv4(host);
    if (octets !== null) {
      if (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127) {
        return "tailnet";
      }
      if (
        octets[0] === 10 ||
        (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
        (octets[0] === 192 && octets[1] === 168)
      ) {
        return "lan";
      }
    }
    return "public";
  } catch {
    return "public";
  }
}

/** Normalize an HTTP(S) or WS(S) candidate endpoint URL. */
export function normalizeCandidateUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.origin;
    }
    if (parsed.protocol === "ws:" || parsed.protocol === "wss:") {
      return parsed.href.replace(/\/+$/u, "");
    }
    return null;
  } catch {
    return null;
  }
}

const VALID_ENDPOINT_KINDS = new Set<WorkerEndpointKind>([
  "lan",
  "tailnet",
  "public",
  "relay",
  "loopback",
]);

/** Parse an untrusted JSON array into validated `WorkerEndpointCandidate[]`. */
export function parseWorkerEndpointCandidates(
  raw: unknown
): WorkerEndpointCandidate[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const items: WorkerEndpointCandidate[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) {
      continue;
    }
    const candidate = entry as Partial<WorkerEndpointCandidate>;
    if (
      typeof candidate.url !== "string" ||
      candidate.url.trim().length === 0
    ) {
      continue;
    }
    const kind: WorkerEndpointKind =
      typeof candidate.kind === "string" &&
      VALID_ENDPOINT_KINDS.has(candidate.kind)
        ? candidate.kind
        : inferWorkerEndpointKind(candidate.url);
    const priority =
      typeof candidate.priority === "number" &&
      Number.isFinite(candidate.priority) &&
      candidate.priority >= 0
        ? candidate.priority
        : WORKER_ENDPOINT_PRIORITY[kind];
    items.push({
      kind,
      url: candidate.url.trim(),
      priority,
      ...(typeof candidate.label === "string" && candidate.label.length > 0
        ? { label: candidate.label }
        : {}),
    });
  }
  return items;
}

/** Deduplicate and deterministically sort candidate Brain endpoints by route priority. */
export function normalizeWorkerEndpoints(
  endpoints: readonly WorkerEndpointCandidate[],
  fallbackUrl?: string
): WorkerEndpointCandidate[] {
  const byUrl = new Map<string, WorkerEndpointCandidate>();

  const add = (candidate: WorkerEndpointCandidate): void => {
    const normalizedUrl = normalizeCandidateUrl(candidate.url);
    if (normalizedUrl === null) {
      return;
    }
    const priority =
      Number.isFinite(candidate.priority) && candidate.priority >= 0
        ? candidate.priority
        : WORKER_ENDPOINT_PRIORITY[candidate.kind];
    const normalized: WorkerEndpointCandidate = {
      kind: candidate.kind,
      url: normalizedUrl,
      priority,
      ...(candidate.label === undefined ? {} : { label: candidate.label }),
    };
    const existing = byUrl.get(normalizedUrl);
    if (
      existing === undefined ||
      normalized.priority < existing.priority ||
      TIER_RANK[normalized.kind] < TIER_RANK[existing.kind]
    ) {
      byUrl.set(normalizedUrl, normalized);
    }
  };

  for (const candidate of endpoints) {
    add(candidate);
  }

  if (fallbackUrl !== undefined && fallbackUrl.trim().length > 0) {
    const kind = inferWorkerEndpointKind(fallbackUrl);
    add({
      kind,
      url: fallbackUrl,
      priority: WORKER_ENDPOINT_PRIORITY[kind],
    });
  }

  return [...byUrl.values()].toSorted(
    (a, b) =>
      TIER_RANK[a.kind] - TIER_RANK[b.kind] ||
      a.priority - b.priority ||
      a.url.localeCompare(b.url)
  );
}

export type EndpointProbeResult =
  | {
      readonly ok: true;
      readonly candidate: WorkerEndpointCandidate;
      readonly brainId: string | null;
      readonly protocolVersion: number | null;
      readonly latencyMs: number;
    }
  | {
      readonly ok: false;
      readonly candidate: WorkerEndpointCandidate;
      readonly reason:
        | "brain_id_mismatch"
        | "invalid_signature"
        | "unhealthy"
        | "network_error"
        | "unsupported_transport";
      readonly actualBrainId?: string;
      readonly detail?: string;
    };

export interface ProbeEndpointOptions {
  readonly expectedBrainId?: string;
  /** Base64url SPKI DER Ed25519 key used to verify a signed `/health` challenge. */
  readonly expectedBrainPublicKey?: string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  /** Optional probe hook for `relay` endpoints (used by T10 blind relay driver). */
  readonly probeRelay?: (
    candidate: WorkerEndpointCandidate
  ) => Promise<EndpointProbeResult>;
}

/** Probe a single candidate endpoint's `/health` route and verify `brainId` and signed challenges. */
export async function probeBrainEndpoint(
  candidate: WorkerEndpointCandidate,
  options: ProbeEndpointOptions = {}
): Promise<EndpointProbeResult> {
  if (candidate.kind === "relay") {
    if (options.probeRelay !== undefined) {
      return await options.probeRelay(candidate);
    }
    return {
      ok: false,
      candidate,
      reason: "unsupported_transport",
      detail: "Blind relay transport is not attached.",
    };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const startedAt = Date.now();
  const expectedBrainPublicKey = options.expectedBrainPublicKey?.trim();
  const requiresSignedChallenge =
    expectedBrainPublicKey !== undefined && expectedBrainPublicKey.length > 0;
  const challenge = requiresSignedChallenge
    ? randomBytes(16).toString("base64url")
    : undefined;
  const healthUrl = new URL("/health", candidate.url);
  if (challenge !== undefined) {
    healthUrl.searchParams.set(BRAIN_HEALTH_CHALLENGE_PARAM, challenge);
  }

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal =
    options.signal === undefined
      ? timeoutSignal
      : AbortSignal.any([options.signal, timeoutSignal]);

  try {
    const response = await fetchFn(healthUrl, {
      method: "GET",
      redirect: "manual",
      signal: combinedSignal,
    });
    if (!response.ok) {
      return {
        ok: false,
        candidate,
        reason: "unhealthy",
        detail: `HTTP ${String(response.status)}`,
      };
    }

    const body = (await response.json()) as {
      ok?: unknown;
      brainId?: unknown;
      protocolVersion?: unknown;
      challenge?: unknown;
      signature?: unknown;
    };

    if (body?.ok !== true) {
      return {
        ok: false,
        candidate,
        reason: "unhealthy",
        detail: "Health endpoint returned ok !== true",
      };
    }

    const actualBrainId =
      typeof body.brainId === "string" && body.brainId.trim().length > 0
        ? body.brainId.trim()
        : null;
    const expectedBrainId = options.expectedBrainId?.trim();

    if (
      expectedBrainId !== undefined &&
      expectedBrainId.length > 0 &&
      actualBrainId !== expectedBrainId
    ) {
      return {
        ok: false,
        candidate,
        reason: "brain_id_mismatch",
        ...(actualBrainId === null ? {} : { actualBrainId }),
        detail: `Expected brainId "${expectedBrainId}", received "${actualBrainId ?? "missing"}".`,
      };
    }

    if (requiresSignedChallenge && expectedBrainPublicKey !== undefined) {
      const responseChallenge =
        typeof body.challenge === "string" ? body.challenge : "";
      const signature =
        typeof body.signature === "string" ? body.signature : "";
      if (
        challenge === undefined ||
        responseChallenge !== challenge ||
        signature.length === 0 ||
        actualBrainId === null
      ) {
        return {
          ok: false,
          candidate,
          reason: "invalid_signature",
          detail:
            "Health response did not include the expected signed challenge.",
        };
      }
      try {
        const publicKey = createPublicKey({
          key: Buffer.from(expectedBrainPublicKey, "base64url"),
          format: "der",
          type: "spki",
        });
        const verified =
          publicKey.asymmetricKeyType === "ed25519" &&
          verify(
            null,
            Buffer.from(
              buildBrainHealthChallengeMessage(actualBrainId, challenge),
              "utf-8"
            ),
            publicKey,
            Buffer.from(signature, "base64url")
          );
        if (!verified) {
          return {
            ok: false,
            candidate,
            reason: "invalid_signature",
            detail:
              "Health challenge signature does not match the Brain public key.",
          };
        }
      } catch {
        return {
          ok: false,
          candidate,
          reason: "invalid_signature",
          detail: "Health challenge signature verification failed.",
        };
      }
    }

    return {
      ok: true,
      candidate,
      brainId: actualBrainId,
      protocolVersion:
        typeof body.protocolVersion === "number" ? body.protocolVersion : null,
      latencyMs: Math.max(0, Date.now() - startedAt),
    };
  } catch (error) {
    return {
      ok: false,
      candidate,
      reason: "network_error",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

export interface SelectBestEndpointOptions extends ProbeEndpointOptions {
  /** URLs that recently dropped; still probed, but deprioritized behind healthy alternatives. */
  readonly deprioritizedUrls?: ReadonlySet<string>;
}

export interface SelectedEndpointRoute {
  readonly candidate: WorkerEndpointCandidate;
  readonly brainId: string | null;
  readonly protocolVersion: number | null;
  readonly latencyMs: number;
  readonly probes: readonly EndpointProbeResult[];
}

/**
 * Concurrently probe candidate endpoints and select the highest-priority verified route.
 *
 * Strictly enforces route tier preference (`lan > tailnet > public > relay > loopback`),
 * breaks ties within a tier by lowest latency, and resolves early as soon as all higher-
 * priority tiers have failed and a winner exists.
 */
export async function selectBestEndpoint(
  endpoints: readonly WorkerEndpointCandidate[],
  options: SelectBestEndpointOptions = {}
): Promise<SelectedEndpointRoute | null> {
  const normalized = normalizeWorkerEndpoints(endpoints);
  if (normalized.length === 0) {
    return null;
  }

  const deprioritized = options.deprioritizedUrls;
  const effectiveTier = (candidate: WorkerEndpointCandidate): number => {
    const base = TIER_RANK[candidate.kind];
    return deprioritized?.has(candidate.url) ? base + 10 : base;
  };

  // Group candidates by effective tier rank so we probe all in parallel while
  // preserving strict tier ordering and returning early when top tiers win.
  const tierMap = new Map<number, WorkerEndpointCandidate[]>();
  for (const candidate of normalized) {
    const tier = effectiveTier(candidate);
    const list = tierMap.get(tier) ?? [];
    list.push(candidate);
    tierMap.set(tier, list);
  }
  const orderedTiers = [...tierMap.entries()].toSorted((a, b) => a[0] - b[0]);

  const probeController = new AbortController();
  const onCallerAbort = (): void => {
    probeController.abort();
  };
  if (options.signal?.aborted) {
    return null;
  }
  options.signal?.addEventListener("abort", onCallerAbort, { once: true });

  const allProbes: EndpointProbeResult[] = [];
  const tierPromises = orderedTiers.map(async ([_tier, candidates]) => {
    const results = await Promise.all(
      candidates.map(async (candidate) => {
        const result = await probeBrainEndpoint(candidate, {
          ...options,
          signal: probeController.signal,
        });
        allProbes.push(result);
        return result;
      })
    );
    const winners = results
      .filter(
        (result): result is Extract<EndpointProbeResult, { ok: true }> =>
          result.ok
      )
      .toSorted(
        (a, b) =>
          a.candidate.priority - b.candidate.priority ||
          a.latencyMs - b.latencyMs ||
          a.candidate.url.localeCompare(b.candidate.url)
      );
    return winners[0] ?? null;
  });

  try {
    for (const tierPromise of tierPromises) {
      const winner = await tierPromise;
      if (winner !== null) {
        // Cancel slower lower-priority probes once a higher-priority tier succeeded.
        probeController.abort();
        return {
          candidate: winner.candidate,
          brainId: winner.brainId,
          protocolVersion: winner.protocolVersion,
          latencyMs: winner.latencyMs,
          probes: allProbes,
        };
      }
    }
    return null;
  } finally {
    options.signal?.removeEventListener("abort", onCallerAbort);
    // Avoid unhandled rejections on cancelled lower-tier promises.
    await Promise.allSettled(tierPromises);
  }
}

/** Stateful wrapper over `selectBestEndpoint` for multi-route Worker and desktop connectors. */
export class EndpointRouter {
  #endpoints: WorkerEndpointCandidate[];
  #brainId: string;

  constructor(options: {
    readonly brainId?: string;
    readonly endpoints: readonly WorkerEndpointCandidate[];
  }) {
    this.#brainId = options.brainId?.trim() ?? "";
    this.#endpoints = normalizeWorkerEndpoints(options.endpoints);
  }

  get brainId(): string {
    return this.#brainId;
  }

  get endpoints(): readonly WorkerEndpointCandidate[] {
    return this.#endpoints;
  }

  update(next: {
    readonly brainId?: string;
    readonly endpoints?: readonly WorkerEndpointCandidate[];
    readonly preserveUrl?: string;
  }): readonly WorkerEndpointCandidate[] {
    // Pin brainId once set so a server push cannot silently rebind a Worker to another Brain.
    if (
      this.#brainId.length === 0 &&
      next.brainId !== undefined &&
      next.brainId.trim().length > 0
    ) {
      this.#brainId = next.brainId.trim();
    }
    if (next.endpoints !== undefined) {
      this.#endpoints = normalizeWorkerEndpoints(
        next.endpoints,
        next.preserveUrl
      );
    }
    return this.#endpoints;
  }

  async selectRoute(
    options: Omit<SelectBestEndpointOptions, "expectedBrainId"> = {}
  ): Promise<SelectedEndpointRoute | null> {
    return await selectBestEndpoint(this.#endpoints, {
      ...options,
      ...(this.#brainId.length > 0 ? { expectedBrainId: this.#brainId } : {}),
    });
  }
}
