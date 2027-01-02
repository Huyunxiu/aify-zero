import { z } from "zod";

/** Built-in Local Computer identifier. Always provisioned and cannot be deleted. */
export const LOCAL_COMPUTER_ID = "local";

/** Display name the built-in Local Computer starts with. */
export const DEFAULT_LOCAL_COMPUTER_NAME = "Local Computer";

/** OS-agnostic Isolation Tiers ranked from weakest to strictest (ADR-0098). */
export const ISOLATION_TIERS = ["direct", "os", "container"] as const;

export type IsolationTier = (typeof ISOLATION_TIERS)[number];

/** Bot-level Isolation Tier choices; `"inherit"` follows the Computer or server default. */
export const BOT_ISOLATION_TIERS = ["inherit", ...ISOLATION_TIERS] as const;

export type BotIsolationTier = (typeof BOT_ISOLATION_TIERS)[number];

/** Monotonic rank table used for cross-OS isolation clamping (`direct < os < container`). */
export const ISOLATION_TIER_RANK: Readonly<Record<IsolationTier, number>> = {
  direct: 0,
  os: 1,
  container: 2,
};

export const isolationTierSchema = z.enum(ISOLATION_TIERS);
export const botIsolationTierSchema = z.enum(BOT_ISOLATION_TIERS);

/** Transport binding for a registered Computer (ADR-0097). */
export const COMPUTER_TRANSPORTS = ["local", "ws", "ssh"] as const;

export type ComputerTransport = (typeof COMPUTER_TRANSPORTS)[number];

export const computerTransportSchema = z.enum(COMPUTER_TRANSPORTS);

/** Live availability status of a registered Computer. */
export const COMPUTER_STATUSES = [
  "online",
  "offline",
  "version_mismatch",
] as const;

export type ComputerStatus = (typeof COMPUTER_STATUSES)[number];

export const computerStatusSchema = z.enum(COMPUTER_STATUSES);

/** Operating system platforms supported by Computers. */
export const COMPUTER_OS_KINDS = ["darwin", "linux", "win32"] as const;

export type ComputerOs = (typeof COMPUTER_OS_KINDS)[number];

export const computerOsSchema = z.enum(COMPUTER_OS_KINDS);

/** Shell dialects a Computer can report on handshake. */
export const COMPUTER_SHELL_KINDS = ["bash", "powershell", "cmd"] as const;

export type ComputerShellKind = (typeof COMPUTER_SHELL_KINDS)[number];

export const computerShellKindSchema = z.enum(COMPUTER_SHELL_KINDS);

/** Compact Computer representation returned in list endpoints and selectors. */
export type ComputerSummary = {
  id: string;
  isLocal: boolean;
  name: string;
  transport: ComputerTransport;
  status: ComputerStatus;
  os: ComputerOs | null;
  arch: string | null;
  shells: ComputerShellKind[];
  supportedIsolationTiers: IsolationTier[];
  defaultIsolationTier: IsolationTier;
  protocolVersion: number | null;
  /** Brain's required Worker protocol major version (for `version_mismatch` display). */
  serverProtocolVersion: number;
  /** Connected Worker's reported version string, when online. */
  workerVersion: string | null;
  /** Connected Worker's reported bundle SHA-256, when online. */
  bundleSha256: string | null;
  /** True when the Worker is online, watchdog-managed, and accepts `worker.update`. */
  canSelfUpdate: boolean;
  /** True when the Brain serves a newer Worker bundle SHA-256 than the connected Worker. */
  updateAvailable: boolean;
  lastSeenAt: number | null;
  createdAt: number;
  updatedAt: number;
};

/** Full Computer detail returned to settings views (plaintext `env` masked to `envKeys`). */
export type ComputerDetail = ComputerSummary & {
  envKeys: string[];
};

export type ResolveTargetComputerInput = {
  /** The Computer bound to the attached Project, when one is attached. */
  readonly projectComputerId?: string | null;
  /** Explicit Computer choice for a project-less Session or Automation. */
  readonly requestedComputerId?: string | null;
  /** Optional default Computer configured on the owning Bot. */
  readonly botDefaultComputerId?: string | null;
};

function nonEmptyId(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Single authoritative formula for resolving a Session or Automation target Computer (ADR-0098).
 *
 * Precedence:
 * 1. Attached Project's Computer
 * 2. Explicit Computer selection (project-less only)
 * 3. Bot default Computer
 * 4. Built-in Local Computer (`"local"`)
 */
export function resolveTargetComputerId(
  input: ResolveTargetComputerInput
): string {
  return (
    nonEmptyId(input.projectComputerId) ??
    nonEmptyId(input.requestedComputerId) ??
    nonEmptyId(input.botDefaultComputerId) ??
    LOCAL_COMPUTER_ID
  );
}
