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

import { ApiError } from "../../errors";
import { probeLocalComputer } from "./computer.probe";
import type { LocalComputerProbeFn } from "./computer.probe";
import type { ComputerRepository } from "./computer.repository";
import type { UpdateComputerInput } from "./computer.schema";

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
  computer: NormalizedComputer
): ComputerSummary {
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
    protocolVersion: computer.protocolVersion,
    lastSeenAt: computer.lastSeenAt,
    createdAt: computer.createdAt,
    updatedAt: computer.updatedAt,
  };
}

/** Map a normalized Computer to its safe API detail view (plaintext `env` masked to `envKeys`). */
export function toComputerDetail(computer: NormalizedComputer): ComputerDetail {
  return {
    ...toComputerSummary(computer),
    envKeys: Object.keys(computer.env).toSorted(),
  };
}

export interface ComputerServiceDeps {
  readonly computers: ComputerRepository;
  /** Optional local host capability probe override for deterministic tests. */
  readonly probeLocal?: LocalComputerProbeFn;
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
        data: { computerId: computer.id, status: computer.status },
      });
    }
    return computer;
  };

  const listComputers = async (): Promise<ComputerSummary[]> => {
    await ensureLocalPresent();
    const rows = await deps.computers.listAll();
    return rows.map((row) => toComputerSummary(normalizeComputerRow(row)));
  };

  const getComputer = async (computerId: string): Promise<ComputerDetail> => {
    const computer = await requireComputer(computerId);
    return toComputerDetail(computer);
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

    return toComputerDetail(normalizeComputerRow(updated));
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
    await deps.computers.deleteById(computerId);
    return { computerId, deleted: true };
  };

  return {
    ensureLocalComputer,
    requireComputer,
    resolveComputerForRun,
    listComputers,
    getComputer,
    updateComputer,
    deleteComputer,
  };
}

export type ComputerService = ReturnType<typeof createComputerService>;
