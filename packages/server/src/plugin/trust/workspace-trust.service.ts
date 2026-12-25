import type {
  ConfigFieldSpec,
  WorkspaceTrustStatus,
} from "@workspace/shared/plugin";
import type { WorkspaceTrustNoticeData } from "@workspace/shared/ws-protocol";

import type { DataPaths } from "../../config";
import { ApiError } from "../../errors";
import type { ProjectRepository } from "../../routers/project/project.repository";
import type { InstallRecordRepository } from "../install-record.repository";
import type { RegistrySourceRepository } from "../registry/registry-source.repository";
import { scanProjectPluginsManifest } from "./project-manifest";
import type { LoadedRepoLocalPlugin } from "./project-manifest";
import type { WorkspaceTrustRepository } from "./workspace-trust.repository";

export interface CreateWorkspaceTrustServiceOptions {
  readonly trustRepo: WorkspaceTrustRepository;
  readonly projects: Pick<ProjectRepository, "findById">;
  readonly installRecords: Pick<
    InstallRecordRepository,
    "listAll" | "findByCanonicalId"
  >;
  readonly registrySources: Pick<RegistrySourceRepository, "listPublic">;
  readonly paths: Pick<DataPaths, "getPluginDataDir">;
  readonly getPluginManifestSchema: (
    canonicalId: string
  ) => Readonly<Record<string, ConfigFieldSpec>> | undefined;
  readonly currentHostVersion?: string;
  /** Optional installer hook used when approving trust to install missing external items. */
  readonly installExternalItem?: (input: {
    readonly canonicalId: string;
    readonly version?: string;
    readonly registry?: string;
    readonly projectRegistries: ReadonlyMap<string, string>;
  }) => Promise<void>;
  /** Optional hook called when re-approving a stale Workspace Trust fingerprint (invalidates repo-local MCP Allow Rules). */
  readonly onTrustFingerprintChanged?: (input: {
    readonly projectId: string;
    readonly repoLocalPlugins: readonly LoadedRepoLocalPlugin[];
  }) => Promise<void> | void;
  /** Operator notification sink invoked when an unattended run downgrades to safe-mode. */
  readonly onSafeModeDowngrade?: (
    notice: WorkspaceTrustNoticeData
  ) => Promise<void> | void;
}

export interface WorkspaceTrustRunEvaluation {
  readonly trustState: WorkspaceTrustStatus["effectiveState"];
  readonly trusted: boolean;
  readonly downgradedForUnattended: boolean;
  readonly repoLocalPlugins: readonly LoadedRepoLocalPlugin[];
  readonly repoExternalCanonicalIds: readonly string[];
  readonly repoConfigByCanonicalId: ReadonlyMap<
    string,
    Readonly<Record<string, unknown>>
  >;
  readonly warnings: readonly string[];
  readonly notice?: WorkspaceTrustNoticeData;
}

/**
 * Host service owning `Workspace Trust` inspection, approval, `dir-sha256`
 * fingerprint invalidation, and unattended `Automation Session` safe-mode
 * downgrade (ADR 0089 §5.6).
 */
export function createWorkspaceTrustService(
  options: CreateWorkspaceTrustServiceOptions
) {
  const {
    trustRepo,
    projects,
    installRecords,
    registrySources,
    paths,
    getPluginManifestSchema,
  } = options;

  const inspectInternal = async (projectId: string) => {
    const project = await projects.findById(projectId);
    if (!project) {
      throw new ApiError("PROJECT_NOT_FOUND", { data: { projectId } });
    }

    const [installed, hostRegistries, stored] = await Promise.all([
      installRecords.listAll(),
      registrySources.listPublic(),
      trustRepo.findByPrimaryDir(project.primaryDir),
    ]);

    const scanned = scanProjectPluginsManifest({
      primaryDir: project.primaryDir,
      paths,
      installedRecords: installed,
      hostRegistryNamespaces: new Set(hostRegistries.map((r) => r.namespace)),
      getPluginManifestSchema,
      ...(options.currentHostVersion === undefined
        ? {}
        : { currentHostVersion: options.currentHostVersion }),
    });

    let effectiveState: WorkspaceTrustStatus["effectiveState"];
    if (!scanned.requiresTrust) {
      effectiveState = "not-required";
    } else if (stored?.state === "safe-mode") {
      effectiveState = "safe-mode";
    } else if (stored?.state === "trusted") {
      effectiveState =
        stored.fingerprint !== null &&
        stored.fingerprint === scanned.fingerprint
          ? "trusted"
          : "stale-fingerprint";
    } else {
      effectiveState = "untrusted";
    }

    const status: WorkspaceTrustStatus = {
      projectId: project.id,
      primaryDir: scanned.primaryDir,
      hasManifest: scanned.hasManifest,
      requiresTrust: scanned.requiresTrust,
      state: stored?.state ?? "untrusted",
      effectiveState,
      currentFingerprint: scanned.fingerprint,
      approvedFingerprint: stored?.fingerprint ?? null,
      summary: scanned.summary,
    };

    return { project, scanned, stored, status };
  };

  return {
    async inspectProject(projectId: string): Promise<WorkspaceTrustStatus> {
      const { status } = await inspectInternal(projectId);
      return status;
    },

    async approveTrust(
      projectId: string,
      approveOptions: { readonly installMissingExternal?: boolean } = {}
    ): Promise<WorkspaceTrustStatus> {
      const { scanned, stored } = await inspectInternal(projectId);
      const fingerprintChanged =
        stored?.state === "trusted" &&
        stored.fingerprint !== null &&
        stored.fingerprint !== scanned.fingerprint;

      // Install missing external items before marking the workspace trusted so a failed install never leaves partial trust.
      if (
        approveOptions.installMissingExternal !== false &&
        options.installExternalItem !== undefined
      ) {
        for (const item of scanned.externalItems) {
          const existing = await installRecords.findByCanonicalId(
            item.canonicalId
          );
          // Never re-enable a Plugin disabled globally by the Operator.
          if (existing !== null) {
            continue;
          }
          await options.installExternalItem({
            canonicalId: item.canonicalId,
            ...(item.version === undefined ? {} : { version: item.version }),
            ...(item.registry === undefined ? {} : { registry: item.registry }),
            projectRegistries: scanned.acceptedProjectRegistries,
          });
        }
      }

      await trustRepo.upsert({
        primaryDir: scanned.primaryDir,
        state: "trusted",
        fingerprint: scanned.fingerprint,
        reviewedSummary: scanned.summary,
      });

      if (fingerprintChanged) {
        await options.onTrustFingerprintChanged?.({
          projectId,
          repoLocalPlugins: scanned.repoLocalPlugins,
        });
      }

      const refreshed = await inspectInternal(projectId);
      return refreshed.status;
    },

    /** Read trusted repository config defaults for one Project without opening a Run. */
    async getTrustedRepoConfig(
      projectId: string
    ): Promise<ReadonlyMap<string, Readonly<Record<string, unknown>>>> {
      try {
        const { scanned, status } = await inspectInternal(projectId);
        return status.effectiveState === "trusted"
          ? scanned.sanitizedConfigByCanonicalId
          : new Map();
      } catch {
        return new Map();
      }
    },

    /** Look up one repo-local Plugin declared under a Project (trusted or pending review) for host configuration. */
    async findRepoLocalPlugin(
      projectId: string,
      canonicalId: string
    ): Promise<LoadedRepoLocalPlugin | null> {
      const { scanned } = await inspectInternal(projectId);
      return (
        scanned.repoLocalPlugins.find(
          (plugin) => plugin.canonicalId === canonicalId
        ) ?? null
      );
    },

    async setSafeMode(projectId: string): Promise<WorkspaceTrustStatus> {
      const { scanned } = await inspectInternal(projectId);
      await trustRepo.upsert({
        primaryDir: scanned.primaryDir,
        state: "safe-mode",
        fingerprint: null,
        reviewedSummary: scanned.summary,
      });
      const refreshed = await inspectInternal(projectId);
      return refreshed.status;
    },

    async revokeTrust(projectId: string): Promise<WorkspaceTrustStatus> {
      const { scanned } = await inspectInternal(projectId);
      await trustRepo.upsert({
        primaryDir: scanned.primaryDir,
        state: "untrusted",
        fingerprint: null,
        reviewedSummary: null,
      });
      const refreshed = await inspectInternal(projectId);
      return refreshed.status;
    },

    async deleteForPrimaryDir(primaryDir: string): Promise<boolean> {
      return await trustRepo.deleteByPrimaryDir(primaryDir);
    },

    async evaluateForRun(input: {
      readonly projectId?: string;
      readonly sessionId: string;
      readonly unattended: boolean;
    }): Promise<WorkspaceTrustRunEvaluation> {
      if (input.projectId === undefined) {
        return {
          trustState: "not-required",
          trusted: false,
          downgradedForUnattended: false,
          repoLocalPlugins: [],
          repoExternalCanonicalIds: [],
          repoConfigByCanonicalId: new Map(),
          warnings: [],
        };
      }

      let scanned: Awaited<ReturnType<typeof inspectInternal>>["scanned"];
      let status: WorkspaceTrustStatus;
      try {
        ({ scanned, status } = await inspectInternal(input.projectId));
      } catch (error) {
        if (
          error instanceof ApiError &&
          (error.code === "WORKSPACE_TRUST_MANIFEST_INVALID" ||
            error.code === "PLUGIN_PATH_CONTAINMENT_VIOLATION")
        ) {
          const project = await projects.findById(input.projectId);
          const primaryDir = project?.primaryDir ?? input.projectId;
          const warning = `Ignored invalid repository .aify-zero/plugins.json under "${primaryDir}": ${error.message}`;
          if (input.unattended) {
            const notice: WorkspaceTrustNoticeData = {
              sessionId: input.sessionId,
              projectId: input.projectId,
              primaryDir,
              reason: "untrusted",
              message: `Unattended run downgraded to safe-mode because repository plugin manifest under "${primaryDir}" is invalid.`,
            };
            await options.onSafeModeDowngrade?.(notice);
            return {
              trustState: "safe-mode",
              trusted: false,
              downgradedForUnattended: true,
              repoLocalPlugins: [],
              repoExternalCanonicalIds: [],
              repoConfigByCanonicalId: new Map(),
              warnings: [warning, notice.message],
              notice,
            };
          }
          return {
            trustState: "untrusted",
            trusted: false,
            downgradedForUnattended: false,
            repoLocalPlugins: [],
            repoExternalCanonicalIds: [],
            repoConfigByCanonicalId: new Map(),
            warnings: [warning],
          };
        }
        throw error;
      }
      if (status.effectiveState === "not-required") {
        return {
          trustState: "not-required",
          trusted: false,
          downgradedForUnattended: false,
          repoLocalPlugins: [],
          repoExternalCanonicalIds: [],
          repoConfigByCanonicalId: new Map(),
          warnings: scanned.summary.warnings,
        };
      }

      if (status.effectiveState === "trusted") {
        return {
          trustState: "trusted",
          trusted: true,
          downgradedForUnattended: false,
          repoLocalPlugins: scanned.repoLocalPlugins,
          repoExternalCanonicalIds: scanned.externalItems.map(
            (i) => i.canonicalId
          ),
          repoConfigByCanonicalId: scanned.sanitizedConfigByCanonicalId,
          warnings: scanned.summary.warnings,
        };
      }

      if (input.unattended) {
        const reason =
          status.effectiveState === "stale-fingerprint"
            ? "stale-fingerprint"
            : status.effectiveState === "safe-mode"
              ? "safe-mode"
              : "untrusted";
        const notice: WorkspaceTrustNoticeData = {
          sessionId: input.sessionId,
          projectId: input.projectId,
          primaryDir: status.primaryDir,
          reason,
          message:
            reason === "stale-fingerprint"
              ? `Unattended run downgraded to safe-mode because repository plugin files changed under "${status.primaryDir}". Re-review Workspace Trust.`
              : `Unattended run downgraded to safe-mode because "${status.primaryDir}" is not trusted for repository plugins.`,
        };
        await options.onSafeModeDowngrade?.(notice);
        return {
          trustState: "safe-mode",
          trusted: false,
          downgradedForUnattended: true,
          repoLocalPlugins: [],
          repoExternalCanonicalIds: [],
          repoConfigByCanonicalId: new Map(),
          warnings: [...scanned.summary.warnings, notice.message],
          notice,
        };
      }

      return {
        trustState: status.effectiveState,
        trusted: false,
        downgradedForUnattended: false,
        repoLocalPlugins: [],
        repoExternalCanonicalIds: [],
        repoConfigByCanonicalId: new Map(),
        warnings: scanned.summary.warnings,
      };
    },
  };
}

export type WorkspaceTrustService = ReturnType<
  typeof createWorkspaceTrustService
>;
