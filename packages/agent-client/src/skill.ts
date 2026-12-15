/**
 * The raw front matter of a SKILL.md, kept as it was written. Fields beyond
 * `name` and `description` (allowed-tools, license, metadata, ...) stay here
 * for callers that know what they are looking for.
 */
export type SkillMetadata = Record<string, unknown>;

/** Where a skill is loaded from. Built-in skills live in application code. */
export type SkillSourceKind = "filesystem" | "database" | "builtin";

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
   * 来源优先级，数字越小越优先。加载器按 source 顺序写入；数据源可以显式
   * 覆盖，让数据库记录排到文件系统前面。
   */
  priority?: number;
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
