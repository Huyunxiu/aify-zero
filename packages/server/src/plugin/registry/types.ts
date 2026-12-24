import type {
  ArtifactSource,
  ConfigFieldSpec,
  DiscoverPage,
  DiscoverQuery,
  InstallRecordFormat,
  McpDistributionOption,
  RegistryAdapterKind,
  RegistryItemRef,
  RequestedPin,
  ResolvedPin,
} from "@workspace/shared/plugin";
import type {
  InstallOptions,
  InstallResult,
  ResolveOptions,
  SearchOptions,
  SearchResult,
  SkillSource,
} from "skills";

import type { RegistryIndexCache } from "./registry-index-cache";
import type { StoredRegistrySource } from "./registry-source.repository";

/** Injectable HTTP fetch function. */
export type RegistryFetchFn = typeof fetch;

/** Injectable Git transport port enforcing hook-disabled 40-char commitSha checkouts. */
export interface GitRunnerPort {
  /** Resolve a Git ref (branch, tag, HEAD, or exact commit SHA) to a 40-char lowercase commitSha. */
  resolveRef(repoUrl: string, ref?: string): Promise<string>;
  /** Clone a Git repo at one exact 40-char commitSha with hooks and recursive submodules disabled. */
  cloneAtCommit(
    repoUrl: string,
    commitSha: string,
    targetDir: string
  ): Promise<void>;
}

/** Injectable host runtime probe used to verify `node`/`npx`/`uvx` availability. */
export interface RuntimeProbePort {
  hasCommand(command: string): Promise<boolean>;
}

/** Thin injectable wrapper over the `skills` library for `skills.sh` and GitHub Skill discovery. */
export interface SkillsClientPort {
  searchSkills(query: string, options?: SearchOptions): Promise<SearchResult>;
  resolveSource(source: string, options?: ResolveOptions): Promise<SkillSource>;
  installSkills(
    source: string | SkillSource,
    options?: InstallOptions
  ): Promise<InstallResult>;
}

/** Result of `RegistryAdapter.resolve()` before atomic staging and ledger persistence. */
export interface ResolvedRegistryItem {
  readonly canonicalId: string;
  readonly name: string;
  readonly displayName?: string;
  readonly description?: string;
  readonly kind: "plugin" | "skill" | "mcp-server";
  readonly format: InstallRecordFormat;
  readonly source: ArtifactSource;
  readonly pin: ResolvedPin;
  readonly registryDependencies: Readonly<Record<string, string>>;
  readonly distributions?: readonly McpDistributionOption[];
  readonly selectedDistribution?: McpDistributionOption;
  readonly configSchema?: Readonly<Record<string, ConfigFieldSpec>>;
  readonly availableVersions?: readonly string[];
  /**
   * Populate `stagingDir` with the immutable files for this pinned revision
   * and return the verified `integrity` digest (`dir-sha256:<hex>`).
   */
  materialize(stagingDir: string): Promise<{
    readonly integrity: string;
    readonly pin: ResolvedPin;
  }>;
}

/** Common contract shared by all four Phase 1 Registry adapter classes. */
export interface RegistryAdapter {
  readonly kind: RegistryAdapterKind;
  discover(query: DiscoverQuery): Promise<DiscoverPage>;
  resolve(
    item: RegistryItemRef,
    pin?: RequestedPin
  ): Promise<ResolvedRegistryItem>;
}

/** Shared runtime dependencies injected into every Registry adapter. */
export interface RegistryAdapterContext {
  readonly source: StoredRegistrySource;
  readonly cache: RegistryIndexCache;
  readonly fetch: RegistryFetchFn;
  readonly git: GitRunnerPort;
  readonly runtimeProbe: RuntimeProbePort;
  readonly skillsClient: SkillsClientPort;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly secretLookup?: (key: string) => string | undefined;
}
