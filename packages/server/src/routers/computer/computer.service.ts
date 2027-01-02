import { createHash, randomBytes, randomUUID } from "node:crypto";

import type {
  ComputerDetail,
  ComputerOs,
  ComputerShellKind,
  ComputerStatus,
  ComputerSummary,
  ComputerTransport,
  IsolationTier,
} from "@workspace/agent-client";
import {
  computerOsSchema,
  computerShellKindSchema,
  computerStatusSchema,
  computerTransportSchema,
  DEFAULT_LOCAL_COMPUTER_NAME,
  isolationTierSchema,
  LOCAL_COMPUTER_ID,
} from "@workspace/agent-client";
import type { ComputerModel } from "@workspace/db";
import { normalizeOsAbsoluteDir, validateLocalDir } from "@workspace/sandbox";
import type { SandboxAdapter, ValidateDirResult } from "@workspace/sandbox";
import { buildPairingCommands } from "@workspace/shared/brain-access";
import type { ReachableEndpoint } from "@workspace/shared/brain-access";
import {
  WORKER_PROTOCOL_VERSION,
  WORKER_WS_CLOSE_REVOKED,
} from "@workspace/worker";
import type { WorkerUpdateResult } from "@workspace/worker";

import { ApiError } from "../../errors";
import { probeLocalComputer } from "./computer.probe";
import type { LocalComputerProbeFn } from "./computer.probe";
import type { ComputerRepository } from "./computer.repository";
import type { UpdateComputerInput } from "./computer.schema";

/** Lifetime of a single-use Pairing Code (10 minutes, ADR-0097). */
export const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;

/** Hash a Pairing Code or Computer Token with SHA-256 before storing or matching. */
export function hashComputerCredential(secret: string): string {
  return createHash("sha256").update(secret, "utf-8").digest("hex");
}

export interface MintedPairingCode {
  readonly id: string;
  readonly code: string;
  readonly expiresAt: number;
  readonly brainId: string;
  readonly brainPublicKey: string;
  readonly brainOrigin: string;
  readonly installShCommand: string;
  readonly installPs1Command: string;
  readonly cliCommand: string;
  readonly deepLink: string;
  readonly endpoints: readonly ReachableEndpoint[];
}

export interface ExchangePairingCodeInput {
  readonly code: string;
  readonly name?: string;
  readonly os?: ComputerOs;
  readonly arch?: string;
  readonly shells?: readonly ComputerShellKind[];
  readonly supportedIsolationTiers?: readonly IsolationTier[];
  readonly protocolVersion?: number;
}

export interface ExchangedPairingResult {
  readonly computerId: string;
  readonly token: string;
  readonly name: string;
}

/**
 * Active execution client for one Remote Computer (implemented by WS/SSH Worker
 * transports in T3/T8 and injectable as a fake Computer in server tests).
 */
export interface WorkerLiveRuntimeInfo {
  readonly workerVersion: string | null;
  readonly bundleSha256: string | null;
  readonly capabilities: readonly string[];
  readonly canSelfUpdate: boolean;
}

export interface TriggerWorkerUpdateResult {
  readonly computerId: string;
  readonly status: "updating" | "up_to_date" | "unsupported";
  readonly activeExecCount: number;
  readonly targetSha256: string | null;
  readonly reason?: string;
}

export interface RemoteComputerClient {
  readonly computerId: string;
  validateDir(path: string): Promise<ValidateDirResult>;
  resolveAdapter(
    tier: IsolationTier,
    image: string | undefined
  ): SandboxAdapter;
}

export interface NormalizedComputer {
  readonly id: string;
  readonly isLocal: boolean;
  readonly name: string;
  readonly transport: ComputerTransport;
  readonly status: ComputerStatus;
  readonly os: ComputerOs | null;
  readonly arch: string | null;
  readonly shells: ComputerShellKind[];
  readonly supportedIsolationTiers: IsolationTier[];
  readonly defaultIsolationTier: IsolationTier;
  readonly env: Record<string, string>;
  readonly protocolVersion: number | null;
  readonly lastSeenAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

function parseUniqueEnumArray<T extends string>(
  raw: unknown,
  schema: {
    safeParse: (
      value: unknown
    ) => { success: true; data: T } | { success: false };
  },
  fallback: readonly T[]
): T[] {
  if (!Array.isArray(raw)) {
    return [...fallback];
  }
  const seen = new Set<T>();
  const items: T[] = [];
  for (const entry of raw) {
    const parsed = schema.safeParse(entry);
    if (parsed.success && !seen.has(parsed.data)) {
      seen.add(parsed.data);
      items.push(parsed.data);
    }
  }
  return items.length > 0 ? items : [...fallback];
}

/** Normalize one persisted Computer row into a strictly typed domain object. */
export function normalizeComputerRow(row: ComputerModel): NormalizedComputer {
  const transport = computerTransportSchema.safeParse(row.transport);
  const status = computerStatusSchema.safeParse(row.status);
  const os = row.os === null ? null : computerOsSchema.safeParse(row.os);
  const defaultTier = isolationTierSchema.safeParse(row.defaultIsolationTier);

  return {
    id: row.id,
    isLocal: row.id === LOCAL_COMPUTER_ID,
    name: row.name,
    transport: transport.success ? transport.data : "ws",
    status: status.success ? status.data : "offline",
    os: os !== null && os.success ? os.data : null,
    arch: row.arch ?? null,
    shells: parseUniqueEnumArray(row.shells, computerShellKindSchema, []),
    supportedIsolationTiers: parseUniqueEnumArray(
      row.supportedIsolationTiers,
      isolationTierSchema,
      ["direct"]
    ),
    defaultIsolationTier: defaultTier.success ? defaultTier.data : "direct",
    env: row.env && typeof row.env === "object" ? { ...row.env } : {},
    protocolVersion: row.protocolVersion ?? null,
    lastSeenAt: row.lastSeenAt?.getTime() ?? null,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
  };
}

/** Map a normalized Computer to its safe list representation. */
export function toComputerSummary(
  computer: NormalizedComputer,
  live?: {
    readonly runtime?: WorkerLiveRuntimeInfo;
    readonly serverBundleSha256?: string | null;
  }
): ComputerSummary {
  const runtime = computer.status === "online" ? live?.runtime : undefined;
  const bundleSha256 = runtime?.bundleSha256 ?? null;
  const serverSha = live?.serverBundleSha256 ?? null;
  const updateAvailable =
    !computer.isLocal &&
    computer.status === "online" &&
    bundleSha256 !== null &&
    serverSha !== null &&
    bundleSha256 !== serverSha;

  return {
    id: computer.id,
    isLocal: computer.isLocal,
    name: computer.name,
    transport: computer.transport,
    status: computer.status,
    os: computer.os,
    arch: computer.arch,
    shells: [...computer.shells],
    supportedIsolationTiers: [...computer.supportedIsolationTiers],
    defaultIsolationTier: computer.defaultIsolationTier,
    protocolVersion: computer.isLocal
      ? WORKER_PROTOCOL_VERSION
      : computer.protocolVersion,
    serverProtocolVersion: WORKER_PROTOCOL_VERSION,
    workerVersion: runtime?.workerVersion ?? null,
    bundleSha256,
    canSelfUpdate: runtime?.canSelfUpdate ?? false,
    updateAvailable,
    lastSeenAt: computer.lastSeenAt,
    createdAt: computer.createdAt,
    updatedAt: computer.updatedAt,
  };
}

/** Map a normalized Computer to its safe API detail view (plaintext `env` masked to `envKeys`). */
export function toComputerDetail(
  computer: NormalizedComputer,
  live?: {
    readonly runtime?: WorkerLiveRuntimeInfo;
    readonly serverBundleSha256?: string | null;
  }
): ComputerDetail {
  return {
    ...toComputerSummary(computer, live),
    envKeys: Object.keys(computer.env).toSorted(),
  };
}

export interface ComputerServiceDeps {
  readonly computers: ComputerRepository;
  /** Optional local host capability probe override for deterministic tests. */
  readonly probeLocal?: LocalComputerProbeFn;
  /** Optional resolver returning an active Remote Computer execution client. */
  readonly resolveRemoteComputer?: (
    computerId: string
  ) => RemoteComputerClient | undefined;
  /** Optional live Worker runtime info resolver from `ComputerHub`. */
  readonly getWorkerRuntimeInfo?: (
    computerId: string
  ) => WorkerLiveRuntimeInfo | undefined;
  /** Optional Brain Worker bundle SHA-256 reader for computing `updateAvailable`. */
  readonly getServerBundleSha256?: () => Promise<string | null>;
  /** Optional manual self-update trigger forwarded to the live Worker watchdog. */
  readonly triggerWorkerUpdate?: (
    computerId: string,
    targetSha256?: string
  ) => Promise<WorkerUpdateResult>;
  /** Optional callback to disconnect a live Worker connection immediately. */
  readonly onDisconnectComputer?: (
    computerId: string,
    code?: number,
    reason?: string
  ) => void;
  /** Optional active-session check returning the busy session id blocking delete. */
  readonly findBusySessionForComputer?: (
    computerId: string
  ) => Promise<string | null>;
  /** Optional clock override for deterministic Pairing Code expiry tests. */
  readonly now?: () => number;
}

/** Create the Computer domain service owning Local Computer provisioning and Computer CRUD. */
export function createComputerService(deps: ComputerServiceDeps) {
  const probeLocal = deps.probeLocal ?? probeLocalComputer;

  /**
   * Ensure the built-in Local Computer (`id = "local"`) exists and reflects the
   * current host's OS, shells, and supported Isolation Tiers.
   */
  const ensureLocalComputer = async (): Promise<NormalizedComputer> => {
    const probed = await probeLocal();
    const now = new Date();
    const existing = await deps.computers.findById(LOCAL_COMPUTER_ID);

    if (!existing) {
      const created = await deps.computers.insert({
        id: LOCAL_COMPUTER_ID,
        name: DEFAULT_LOCAL_COMPUTER_NAME,
        transport: "local",
        status: "online",
        os: probed.os,
        arch: probed.arch,
        shells: [...probed.shells],
        supportedIsolationTiers: [...probed.supportedIsolationTiers],
        defaultIsolationTier: "direct",
        env: {},
        lastSeenAt: now,
      });
      return normalizeComputerRow(created);
    }

    const updated = await deps.computers.updateRow(LOCAL_COMPUTER_ID, {
      transport: "local",
      status: "online",
      os: probed.os,
      arch: probed.arch,
      shells: [...probed.shells],
      supportedIsolationTiers: [...probed.supportedIsolationTiers],
      lastSeenAt: now,
    });

    return normalizeComputerRow(updated ?? existing);
  };

  /** Ensure Local Computer exists if missing (without re-probing on every read once present). */
  const ensureLocalPresent = async (): Promise<NormalizedComputer> => {
    const existing = await deps.computers.findById(LOCAL_COMPUTER_ID);
    if (existing) {
      return normalizeComputerRow(existing);
    }
    return await ensureLocalComputer();
  };

  /** Look up any registered Computer for configuration or metadata reads. */
  const requireComputer = async (
    computerId: string = LOCAL_COMPUTER_ID
  ): Promise<NormalizedComputer> => {
    if (computerId === LOCAL_COMPUTER_ID) {
      return await ensureLocalPresent();
    }
    const row = await deps.computers.findById(computerId);
    if (!row) {
      throw new ApiError("COMPUTER_NOT_FOUND", { data: { computerId } });
    }
    return normalizeComputerRow(row);
  };

  /**
   * Resolve a Computer for session execution and fail closed when it is not online (ADR-0097).
   */
  const resolveComputerForRun = async (
    computerId: string = LOCAL_COMPUTER_ID
  ): Promise<NormalizedComputer> => {
    const computer = await requireComputer(computerId);
    if (computer.status !== "online") {
      throw new ApiError("COMPUTER_UNAVAILABLE", {
        ...(computer.status === "version_mismatch"
          ? {
              message: `Computer "${computer.name}" has an incompatible Worker protocol version (Worker v${String(computer.protocolVersion ?? "?")} / Brain v${String(WORKER_PROTOCOL_VERSION)}). Update the Worker before starting a run.`,
            }
          : {}),
        data: { computerId: computer.id, status: computer.status },
      });
    }
    return computer;
  };

  const readServerBundleSha256 = async (): Promise<string | null> => {
    try {
      return (await deps.getServerBundleSha256?.()) ?? null;
    } catch {
      return null;
    }
  };

  const listComputers = async (): Promise<ComputerSummary[]> => {
    await ensureLocalPresent();
    const [rows, serverBundleSha256] = await Promise.all([
      deps.computers.listAll(),
      readServerBundleSha256(),
    ]);
    return rows.map((row) => {
      const normalized = normalizeComputerRow(row);
      const runtime = deps.getWorkerRuntimeInfo?.(normalized.id);
      return toComputerSummary(normalized, {
        ...(runtime === undefined ? {} : { runtime }),
        serverBundleSha256,
      });
    });
  };

  const getComputer = async (computerId: string): Promise<ComputerDetail> => {
    const [computer, serverBundleSha256] = await Promise.all([
      requireComputer(computerId),
      readServerBundleSha256(),
    ]);
    const runtime = deps.getWorkerRuntimeInfo?.(computer.id);
    return toComputerDetail(computer, {
      ...(runtime === undefined ? {} : { runtime }),
      serverBundleSha256,
    });
  };

  const updateComputer = async (
    input: UpdateComputerInput
  ): Promise<ComputerDetail> => {
    const current = await requireComputer(input.computerId);

    if (
      input.defaultIsolationTier !== undefined &&
      !current.supportedIsolationTiers.includes(input.defaultIsolationTier)
    ) {
      throw new ApiError("ISOLATION_TIER_UNSUPPORTED", {
        data: {
          computerId: current.id,
          tier: input.defaultIsolationTier,
          supported: current.supportedIsolationTiers,
        },
      });
    }

    let nextEnv = current.env;
    if (input.envPatch !== undefined) {
      const envMap = new Map(Object.entries(current.env));
      for (const [key, value] of Object.entries(input.envPatch)) {
        if (value === null) {
          envMap.delete(key);
        } else {
          envMap.set(key, value);
        }
      }
      nextEnv = Object.fromEntries(envMap);
    }

    const updated = await deps.computers.updateRow(current.id, {
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.defaultIsolationTier === undefined
        ? {}
        : { defaultIsolationTier: input.defaultIsolationTier }),
      ...(input.envPatch === undefined ? {} : { env: nextEnv }),
    });

    if (!updated) {
      throw new ApiError("COMPUTER_NOT_FOUND", {
        data: { computerId: input.computerId },
      });
    }

    const normalized = normalizeComputerRow(updated);
    const serverBundleSha256 = await readServerBundleSha256();
    const runtime = deps.getWorkerRuntimeInfo?.(normalized.id);
    return toComputerDetail(normalized, {
      ...(runtime === undefined ? {} : { runtime }),
      serverBundleSha256,
    });
  };

  const nowMs = (): number => deps.now?.() ?? Date.now();

  const createPairingCode = async (input: {
    readonly name?: string;
    readonly brainOrigin: string;
    readonly brainId?: string;
    readonly brainPublicKey?: string;
    readonly endpoints?: readonly ReachableEndpoint[];
  }): Promise<MintedPairingCode> => {
    const code = `aify-pair-${randomBytes(12).toString("base64url")}`;
    const codeHash = hashComputerCredential(code);
    const expiresAtMs = nowMs() + PAIRING_CODE_TTL_MS;
    const trimmedName = input.name?.trim();
    const record = await deps.computers.createPairingCode({
      codeHash,
      ...(trimmedName ? { computerName: trimmedName } : {}),
      expiresAt: new Date(expiresAtMs),
    });

    const brainId = input.brainId ?? "";
    const brainPublicKey = input.brainPublicKey ?? "";
    const commands = buildPairingCommands({
      brainOrigin: input.brainOrigin,
      code,
      ...(brainId.length > 0 ? { brainId } : {}),
      ...(trimmedName ? { name: trimmedName } : {}),
    });

    return {
      id: record.id,
      code,
      expiresAt: expiresAtMs,
      brainId,
      brainPublicKey,
      brainOrigin: commands.brainOrigin,
      installShCommand: commands.installShCommand,
      installPs1Command: commands.installPs1Command,
      cliCommand: commands.cliCommand,
      deepLink: commands.deepLink,
      endpoints: input.endpoints ? [...input.endpoints] : [],
    };
  };

  const exchangePairingCode = async (
    input: ExchangePairingCodeInput
  ): Promise<ExchangedPairingResult> => {
    const codeHash = hashComputerCredential(input.code.trim());
    const computerId = randomUUID();
    const now = new Date(nowMs());
    const consumed = await deps.computers.consumePairingCodeByHash(
      codeHash,
      now,
      computerId
    );
    if (consumed === null) {
      throw new ApiError("PAIRING_CODE_INVALID");
    }

    const token = `aify_ct_${randomBytes(32).toString("base64url")}`;
    const tokenHash = hashComputerCredential(token);
    const name =
      input.name?.trim() || consumed.computerName?.trim() || "Remote Computer";
    const shells =
      input.shells && input.shells.length > 0 ? [...input.shells] : [];
    const supportedIsolationTiers: IsolationTier[] =
      input.supportedIsolationTiers && input.supportedIsolationTiers.length > 0
        ? [...input.supportedIsolationTiers]
        : ["direct"];

    await deps.computers.insert({
      id: computerId,
      name,
      transport: "ws",
      status: "offline",
      os: input.os ?? null,
      arch: input.arch ?? null,
      shells,
      supportedIsolationTiers,
      defaultIsolationTier: "direct",
      env: {},
      tokenHash,
      protocolVersion: input.protocolVersion ?? WORKER_PROTOCOL_VERSION,
      lastSeenAt: now,
    });

    return { computerId, token, name };
  };

  const authenticateWorkerToken = async (
    rawToken: string
  ): Promise<NormalizedComputer | null> => {
    const trimmed = rawToken.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const row = await deps.computers.findByTokenHash(
      hashComputerCredential(trimmed)
    );
    if (!row || row.id === LOCAL_COMPUTER_ID) {
      return null;
    }
    return normalizeComputerRow(row);
  };

  const triggerWorkerUpdate = async (
    computerId: string
  ): Promise<TriggerWorkerUpdateResult> => {
    if (computerId === LOCAL_COMPUTER_ID) {
      throw new ApiError("BAD_REQUEST", {
        message:
          "The built-in Local Computer runs in-process and does not update separately.",
      });
    }
    const computer = await requireComputer(computerId);
    if (computer.status !== "online") {
      throw new ApiError("COMPUTER_UNAVAILABLE", {
        data: { computerId: computer.id, status: computer.status },
      });
    }
    const serverBundleSha256 = await readServerBundleSha256();
    if (serverBundleSha256 === null) {
      return {
        computerId: computer.id,
        status: "unsupported",
        activeExecCount: 0,
        targetSha256: null,
        reason: "Worker bundle is not built on this Brain server.",
      };
    }
    const liveInfo = deps.getWorkerRuntimeInfo?.(computer.id);
    if (
      liveInfo?.bundleSha256 !== null &&
      liveInfo?.bundleSha256 !== undefined &&
      liveInfo.bundleSha256 === serverBundleSha256
    ) {
      return {
        computerId: computer.id,
        status: "up_to_date",
        activeExecCount: 0,
        targetSha256: serverBundleSha256,
      };
    }
    if (deps.triggerWorkerUpdate === undefined) {
      return {
        computerId: computer.id,
        status: "unsupported",
        activeExecCount: 0,
        targetSha256: serverBundleSha256,
        reason: "Remote Worker updates are unavailable on this server.",
      };
    }
    const result = await deps.triggerWorkerUpdate(
      computer.id,
      serverBundleSha256 ?? undefined
    );
    return {
      computerId: computer.id,
      status: result.accepted ? "updating" : "unsupported",
      activeExecCount: result.activeExecCount,
      targetSha256: serverBundleSha256,
      ...(result.reason === undefined ? {} : { reason: result.reason }),
    };
  };

  const revokeComputerToken = async (
    computerId: string
  ): Promise<ComputerDetail> => {
    if (computerId === LOCAL_COMPUTER_ID) {
      throw new ApiError("BAD_REQUEST", {
        message: "The built-in Local Computer has no Computer Token to revoke.",
      });
    }
    const existing = await deps.computers.findById(computerId);
    if (!existing) {
      throw new ApiError("COMPUTER_NOT_FOUND", { data: { computerId } });
    }
    const updated = await deps.computers.updateRow(computerId, {
      tokenHash: null,
      status: "offline",
    });
    deps.onDisconnectComputer?.(
      computerId,
      WORKER_WS_CLOSE_REVOKED,
      "computer token revoked"
    );
    return toComputerDetail(normalizeComputerRow(updated ?? existing));
  };

  const deleteComputer = async (
    computerId: string
  ): Promise<{ computerId: string; deleted: boolean }> => {
    if (computerId === LOCAL_COMPUTER_ID) {
      throw new ApiError("CANNOT_DELETE_LOCAL_COMPUTER", {
        data: { computerId },
      });
    }
    const existing = await deps.computers.findById(computerId);
    if (!existing) {
      throw new ApiError("COMPUTER_NOT_FOUND", { data: { computerId } });
    }

    const busySessionId = await deps.findBusySessionForComputer?.(computerId);
    if (busySessionId !== null && busySessionId !== undefined) {
      throw new ApiError("COMPUTER_BUSY", {
        data: { computerId, sessionId: busySessionId },
      });
    }

    deps.onDisconnectComputer?.(
      computerId,
      WORKER_WS_CLOSE_REVOKED,
      "computer deleted"
    );
    await deps.computers.deleteById(computerId);
    return { computerId, deleted: true };
  };

  /**
   * Validate and normalize one Project directory through the target Computer's
   * execution seam so cross-OS paths are never mangled by the Brain's OS.
   */
  const validateDir = async (
    computerId: string,
    inputPath: string
  ): Promise<string> => {
    const computer = await requireComputer(computerId);

    if (computer.id === LOCAL_COMPUTER_ID) {
      const result = await validateLocalDir(inputPath);
      if (!result.valid || result.normalizedPath === undefined) {
        throw new ApiError("PROJECT_DIR_INVALID", {
          data: {
            computerId: computer.id,
            path: inputPath,
            reason: result.reason ?? "Invalid project directory.",
          },
        });
      }
      return result.normalizedPath;
    }

    const remote = deps.resolveRemoteComputer?.(computer.id);
    if (remote !== undefined) {
      const result = await remote.validateDir(inputPath);
      if (!result.valid || result.normalizedPath === undefined) {
        throw new ApiError("PROJECT_DIR_INVALID", {
          data: {
            computerId: computer.id,
            path: inputPath,
            reason: result.reason ?? "Invalid project directory.",
          },
        });
      }
      return result.normalizedPath;
    }

    // No live Worker transport attached yet: validate path syntax against the
    // Computer's declared OS without touching the Brain's host filesystem.
    const targetOs = computer.os ?? "linux";
    const normalized = normalizeOsAbsoluteDir(inputPath, targetOs);
    if (normalized === null) {
      throw new ApiError("PROJECT_DIR_INVALID", {
        data: {
          computerId: computer.id,
          path: inputPath,
          reason:
            targetOs === "win32"
              ? "Path must be a valid Windows absolute path."
              : "Path must be a valid POSIX absolute path.",
        },
      });
    }
    return normalized;
  };

  return {
    ensureLocalComputer,
    requireComputer,
    resolveComputerForRun,
    listComputers,
    getComputer,
    updateComputer,
    deleteComputer,
    createPairingCode,
    exchangePairingCode,
    authenticateWorkerToken,
    revokeComputerToken,
    triggerWorkerUpdate,
    validateDir,
  };
}

export type ComputerService = ReturnType<typeof createComputerService>;
