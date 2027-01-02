/**
 * Shared Brain Identity, Reachable Endpoint, Access Mode, and Pairing Command contracts.
 *
 * Keeps server routes, desktop shell, and UI components on one authoritative schema
 * and command-builder without duplicating URL formatting or reachability rules.
 */
import { z } from "zod";

/** Environment flag telling the embedded desktop server to use port 0 while loopback-only. */
export const EPHEMERAL_WHEN_LOOPBACK_ENV = "AIFY_EPHEMERAL_WHEN_LOOPBACK";

/** Environment flag disabling mDNS UDP multicast sockets (used in isolated tests). */
export const DISABLE_MDNS_ENV = "AIFY_DISABLE_MDNS";

/** Prefix for every permanent cryptographic Brain identifier. */
export const BRAIN_ID_PREFIX = "aify_br_";

/** Public Worker installer route paths hosted by the Brain server. */
export const WORKER_INSTALL_SH_PATH = "/api/worker/install.sh";
export const WORKER_INSTALL_PS1_PATH = "/api/worker/install.ps1";

/** Network route categories ranked from lowest latency to widest fallback. */
export const REACHABLE_ENDPOINT_KINDS = [
  "lan",
  "tailnet",
  "public",
  "relay",
  "loopback",
] as const;

export type ReachableEndpointKind = (typeof REACHABLE_ENDPOINT_KINDS)[number];

export const reachableEndpointKindSchema = z.enum(REACHABLE_ENDPOINT_KINDS);

/** Default routing priority by endpoint kind (lower number = higher priority). */
export const ENDPOINT_KIND_PRIORITY: Readonly<
  Record<ReachableEndpointKind, number>
> = {
  lan: 10,
  tailnet: 20,
  public: 30,
  relay: 40,
  loopback: 100,
};

/** Reasons why a discovered candidate endpoint is not currently reachable. */
export const ENDPOINT_UNAVAILABLE_REASONS = [
  "loopback_only",
  "relay_disconnected",
  "not_configured",
] as const;

export type EndpointUnavailableReason =
  (typeof ENDPOINT_UNAVAILABLE_REASONS)[number];

export const endpointUnavailableReasonSchema = z.enum(
  ENDPOINT_UNAVAILABLE_REASONS
);

/** Effective Brain network exposure mode. */
export const ACCESS_MODES = ["loopback_only", "lan", "public"] as const;

export type AccessMode = (typeof ACCESS_MODES)[number];

export const accessModeSchema = z.enum(ACCESS_MODES);

/** Where a candidate endpoint was discovered or configured. */
export const REACHABLE_ENDPOINT_SOURCES = [
  "env",
  "custom",
  "tailscale_serve",
  "tailnet_ip",
  "lan_interface",
  "relay",
  "loopback",
] as const;

export type ReachableEndpointSource =
  (typeof REACHABLE_ENDPOINT_SOURCES)[number];

export const reachableEndpointSourceSchema = z.enum(REACHABLE_ENDPOINT_SOURCES);

/** Reserved configuration slot for an end-to-end encrypted Blind Relay (T10). */
export const blindRelayConfigSchema = z.object({
  id: z.string().trim().min(1).max(128),
  url: z
    .string()
    .trim()
    .refine((value) => {
      try {
        const parsed = new URL(value);
        return parsed.protocol === "wss:" || parsed.protocol === "ws:";
      } catch {
        return false;
      }
    }, "Relay URL must use ws:// or wss://"),
  enabled: z.boolean(),
  label: z.string().trim().max(100).optional(),
  authTokenEnv: z.string().trim().max(128).optional(),
});

export type BlindRelayConfig = z.infer<typeof blindRelayConfigSchema>;

/** Persisted `<dataRoot>/network-access.json` configuration schema. */
export const networkAccessConfigSchema = z.object({
  version: z.literal(1),
  lanAccessEnabled: z.boolean(),
  fixedPort: z.number().int().min(1).max(65_535).nullable(),
  mdnsEnabled: z.boolean(),
  customPublicOrigin: z.string().trim().min(1).nullable(),
  relays: z.array(blindRelayConfigSchema),
});

export type NetworkAccessConfig = z.infer<typeof networkAccessConfigSchema>;

/** One candidate Brain address with honest reachability metadata. */
export const reachableEndpointSchema = z.object({
  id: z.string().min(1),
  kind: reachableEndpointKindSchema,
  url: z.string().min(1),
  label: z.string().min(1),
  priority: z.number().int().nonnegative(),
  reachable: z.boolean(),
  unavailableReason: endpointUnavailableReasonSchema.optional(),
  source: reachableEndpointSourceSchema,
  interfaceName: z.string().optional(),
});

export type ReachableEndpoint = z.infer<typeof reachableEndpointSchema>;

/** Full Brain network access snapshot returned to UI and desktop callers. */
export const brainAccessSnapshotSchema = z.object({
  brainId: z.string().min(1),
  ed25519PublicKey: z.string().min(1),
  x25519PublicKey: z.string().min(1),
  protocolVersion: z.number().int().positive(),
  accessMode: accessModeSchema,
  listenHost: z.string().min(1),
  listenPort: z.number().int().nonnegative(),
  lanAccessEnabled: z.boolean(),
  fixedPort: z.number().int().min(1).max(65_535).nullable(),
  mdnsEnabled: z.boolean(),
  mdnsActive: z.boolean(),
  customPublicOrigin: z.string().nullable(),
  envPublicOrigin: z.string().nullable(),
  relays: z.array(blindRelayConfigSchema),
  endpoints: z.array(reachableEndpointSchema),
  recommendedEndpoint: reachableEndpointSchema.nullable(),
  hasExternalReachableEndpoint: z.boolean(),
});

export type BrainAccessSnapshot = z.infer<typeof brainAccessSnapshotSchema>;

/** Public response shape of `GET /health`. */
export interface BrainHealthResponse {
  readonly ok: true;
  readonly brainId: string;
  readonly protocolVersion: number;
  readonly pid: number;
  readonly uptime: number;
  /** Echoed nonce when the request carries a `challenge` query parameter. */
  readonly challenge?: string;
  /** Base64url Ed25519 signature over the domain-separated health challenge message. */
  readonly signature?: string;
}

/** Validate and normalize a bare HTTP(S) origin string (`scheme://host[:port]`). */
export function normalizeHttpOrigin(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error("Origin must be an absolute http:// or https:// URL.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Origin must use http:// or https://.");
  }

  if (
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    throw new Error(
      "Origin must be a bare origin without path, query, fragment, or credentials."
    );
  }

  return parsed.origin;
}

/** Quote an arbitrary string safely as a single POSIX shell word. */
export function posixSingleQuote(value: string): string {
  return `'${value.replaceAll("'", "'\"'\"'")}'`;
}

export interface PairingCommandBundle {
  readonly brainOrigin: string;
  readonly installShCommand: string;
  readonly installPs1Command: string;
  readonly cliCommand: string;
  readonly deepLink: string;
}

/**
 * Build the three pure-Worker pairing commands and the pairing deep link from
 * one origin and one Pairing Code.
 *
 * Both the server (`createPairingCode`) and the UI endpoint switcher call this
 * single function so switching endpoints updates commands immediately without
 * minting or consuming another Pairing Code.
 */
export function buildPairingCommands(options: {
  readonly brainOrigin: string;
  readonly code: string;
  readonly brainId?: string;
  readonly name?: string;
}): PairingCommandBundle {
  const origin = options.brainOrigin.trim().replace(/\/+$/u, "");
  const code = options.code.trim();
  const trimmedName = options.name?.trim();
  const query = new URLSearchParams({ code });
  if (trimmedName && trimmedName.length > 0) {
    query.set("name", trimmedName);
  }
  const shUrl = `${origin}${WORKER_INSTALL_SH_PATH}?${query.toString()}`;
  const ps1Url = `${origin}${WORKER_INSTALL_PS1_PATH}?${query.toString()}`;
  const cliNameFlag =
    trimmedName && trimmedName.length > 0
      ? ` --name ${posixSingleQuote(trimmedName)}`
      : "";

  const deepLinkParams = new URLSearchParams({
    origin,
    code,
  });
  if (options.brainId && options.brainId.trim().length > 0) {
    deepLinkParams.set("brainId", options.brainId.trim());
  }
  if (trimmedName && trimmedName.length > 0) {
    deepLinkParams.set("name", trimmedName);
  }

  return {
    brainOrigin: origin,
    installShCommand: `curl -fsSL ${posixSingleQuote(shUrl)} | sh`,
    installPs1Command: `irm '${ps1Url.replaceAll("'", "''")}' | iex`,
    cliCommand: `aify worker join ${posixSingleQuote(origin)} ${posixSingleQuote(code)}${cliNameFlag}`,
    deepLink: `aify://pair?${deepLinkParams.toString()}`,
  };
}
