import type { CapabilityOrigin } from "@workspace/shared/plugin";

/**
 * The raw front matter of a SKILL.md, kept as it was written. Fields beyond
 * `name` and `description` (allowed-tools, license, metadata, ...) stay here
 * for callers that know what they are looking for.
 */
export type SkillMetadata = Record<string, unknown>;

/** Where a skill is loaded from. Built-in skills live in application code. */
export type SkillSourceKind = "filesystem" | "database" | "builtin";

/** Capability Origin of one Skill at runtime (ADR 0087, ADR 0089). */
export type SkillOrigin = CapabilityOrigin;

/** Owning managed package metadata for a `plugin` or standalone `registry` Skill. */
export type SkillPackageIdentity = {
  readonly kind: "plugin" | "registry";
  readonly canonicalId: string;
  readonly pluginName: string;
  readonly installId?: string;
};

export type SkillCategory = "project" | "bot" | "global" | "builtin";

/**
 * One kind of problem a scan can meet. The server does not write prose: the
 * interface turns each code into a sentence, so a message has one language.
 */
export type SkillDiagnosticCode =
  /** The front matter parsed only after the scanner quoted a value. */
  | "front-matter-recovered"
  /** No description, so the model has no reason to load the skill. */
  | "missing-description"
  /** The name in the front matter is not the name of the directory. */
  | "name-mismatch"
  /** Another skill of the same name won the lookup, so this one is unreachable. */
  | "shadowed"
  /** Managed skill received an automatic prefix because another active package used the same bare name. */
  | "disambiguated"
  /** The front matter did not parse, so the file produced no skill. */
  | "unparsable-front-matter"
  /** The scan stopped at a bound before it read every directory. */
  | "scan-truncated";

export type SkillDiagnostic = {
  code: SkillDiagnosticCode;
  /** The skill the problem is about, when it is not the skill carrying the list. */
  name?: string;
  /** The value that explains the code, such as the directory that owns the name. */
  detail?: string;
};

export type SkillInfo = {
  name: string;
  description: string;
  location: string;
  dir: string;
  content: string;
  category: SkillCategory;
  metadata: SkillMetadata;
  source: SkillSourceKind;
  /**
   * Source priority, smaller numbers rank first within the same host scope.
   */
  priority?: number;
  /** Explicit Capability Origin (`builtin`, `host`, `registry`, or `plugin`). */
  origin?: SkillOrigin;
  /** Owning package metadata for managed `plugin` and standalone `registry` Skills. */
  packageIdentity?: SkillPackageIdentity;
  /** Bare skill name before automatic prefix disambiguation. */
  originalName?: string;
  /** Fully qualified lookup aliases accepted by `load-skill` for an active managed Skill. */
  qualifiedNames?: readonly string[];
  /** The problems the scan found in this skill. Absent when it found none. */
  diagnostics?: readonly SkillDiagnostic[];
};

export type CreateSkillInput = {
  name: string;
  description: string;
  content: string;
  category?: SkillCategory;
  skillDir?: string;
};

export type UpdateSkillInput = Partial<CreateSkillInput> & { name: string };
