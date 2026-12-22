import { existsSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

import type {
  BotGlobalSkillsMode,
  SkillDiagnostic,
} from "@workspace/agent-client";
import { glob } from "glob";

import {
  getGlobalResourceRoots,
  getProjectResourceRoots,
} from "../resource-dirs";
import { getStringField, parseSkillSource } from "./front-matter";
import type { SkillCategory, SkillInfo, SkillMetadata } from "./skill-types";

/** 技能目录，按优先级排列：越靠前优先级越高。 */
export const SKILL_DIRS = [".aify-studio", ".agents", ".claude"];
export const SKILL_PATTERN = "skills/**/SKILL.md";
export const BOT_SKILL_PATTERN = "**/SKILL.md";

/** Directories that never hold a skill worth reading. */
const NEVER_SCANNED = ["**/node_modules/**", "**/.git/**"];

/**
 * The deepest a SKILL.md can sit below a resource root.
 *
 * `skills/group/name/SKILL.md` is 4 segments. A deeper match is a copy inside
 * another tool's checkout, not a skill this project installed.
 */
const MAX_SKILL_DEPTH = 5;

/** How many SKILL.md files one scan reads before it stops. */
const DEFAULT_MAX_SKILL_FILES = 2000;

export type SkillScanOptions = {
  /** Project directory to scan for `.aify-studio/skills` and `.agents/skills`. */
  projectDir?: string;
  /** Whether to scan `projectDir` (defaults to true when `projectDir` is set). */
  scanProject?: boolean;
  /** Bot private skills directory (`<botHome>/skills`). */
  botSkillsDir?: string;
  /** How host global skills are inherited (`none` | `all` | `selected`; defaults to `all`). */
  globalMode?: BotGlobalSkillsMode;
  /** Allowed host global skill names when `globalMode === "selected"`. */
  globalNames?: readonly string[];
  /** Host global skill names disabled across every Bot. Does not affect Bot, Project, or Built-in skills. */
  disabledGlobalNames?: readonly string[];
  /** Home directory containing global skill roots. Defaults to `os.homedir()`. */
  homeDir?: string;
  /** How many SKILL.md files this scan may read. Defaults to 2000. */
  maxSkillFiles?: number;
};

/** Front matter can parse to anything; only a mapping carries metadata. */
function toMetadata(data: unknown): SkillMetadata {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return {};
  }

  return data as SkillMetadata;
}

/** The real path of a resource root, or the root itself when it does not exist. */
function resolveRoot(root: string): string {
  try {
    return realpathSync(root);
  } catch {
    return root;
  }
}

/**
 * The problems this skill carries. An absent list means a clean skill, so the
 * caller can show a warning without asking whether the list is empty.
 */
function diagnosticsFor(input: {
  description: string;
  declaredName: string | undefined;
  directory: string;
  recovered: boolean;
}): SkillDiagnostic[] | undefined {
  const diagnostics: SkillDiagnostic[] = [];

  if (input.recovered) {
    diagnostics.push({ code: "front-matter-recovered" });
  }
  if (input.declaredName && input.declaredName !== input.directory) {
    diagnostics.push({ code: "name-mismatch", detail: input.directory });
  }
  if (input.description === "") {
    diagnostics.push({ code: "missing-description" });
  }

  return diagnostics.length > 0 ? diagnostics : undefined;
}

/** A skill paired with the rank that decides where it sits in the lookup order. */
type RankedSkill = { skill: SkillInfo; rank: [number, number, number] };

function categoryRank(category: SkillCategory): number {
  switch (category) {
    case "project": {
      return 0;
    }
    case "bot": {
      return 1;
    }
    case "global": {
      return 2;
    }
    case "builtin": {
      return 3;
    }
    default: {
      return 4;
    }
  }
}

/**
 * Where a skill sits in the lookup order, compared in sequence:
 * 1. Scope: project overrides bot, bot overrides global, and global overrides builtin.
 * 2. Source priority: smaller numbers override larger numbers across sources.
 * 3. Directory order: within one source, earlier entries in `dirs` win.
 */
function skillRank(
  skill: SkillInfo,
  dirs: readonly string[]
): [number, number, number] {
  const level = categoryRank(skill.category);
  const source = skill.priority ?? 0;
  const index = dirs.indexOf(skill.dir);
  // A dir outside `dirs` can only come from a hand-built fixture; it ranks last.
  return [level, source, index === -1 ? dirs.length : index];
}

/**
 * Orders two ranked skills strongest-first: by rank, then by location so that
 * skills of equal rank resolve the same way on every scan.
 */
function compareSkills(a: RankedSkill, b: RankedSkill): number {
  if (a.rank[0] !== b.rank[0]) {
    return a.rank[0] - b.rank[0];
  }
  if (a.rank[1] !== b.rank[1]) {
    return a.rank[1] - b.rank[1];
  }
  if (a.rank[2] !== b.rank[2]) {
    return a.rank[2] - b.rank[2];
  }
  return a.skill.location.localeCompare(b.skill.location);
}

/** One entry per key: the strongest skill that answered to it, and the rest. */
type Kept<T extends string> = {
  kept: RankedSkill[];
  dropped: { entry: RankedSkill; keeper: RankedSkill }[];
  keyOf: (entry: RankedSkill) => T;
};

/**
 * Keeps the strongest entry for each key, in rank order.
 *
 * The scan needs this twice, once per file and once per name, and both times
 * the question is the same: of these, which one wins? A single loop answers it.
 */
function keepStrongest<T extends string>(
  skills: readonly SkillInfo[],
  dirs: readonly string[],
  keyOf: (entry: RankedSkill) => T
): Kept<T> {
  const held = new Map<T, RankedSkill>();
  const dropped: { entry: RankedSkill; keeper: RankedSkill }[] = [];

  for (const skill of skills) {
    const entry: RankedSkill = { skill, rank: skillRank(skill, dirs) };
    const key = keyOf(entry);
    const current = held.get(key);
    if (!current) {
      held.set(key, entry);
      continue;
    }
    const keeper = compareSkills(entry, current) < 0 ? entry : current;
    const loser = keeper === entry ? current : entry;
    held.set(key, keeper);
    dropped.push({ entry: loser, keeper });
  }

  return { kept: [...held.values()].toSorted(compareSkills), dropped, keyOf };
}

/** Splits the skills into the winners and the names that lost their skill. */
function pickWinners(
  skills: readonly SkillInfo[],
  dirs: readonly string[]
): {
  winners: SkillInfo[];
  shadowed: { skill: SkillInfo; winner: SkillInfo }[];
} {
  const { kept, dropped } = keepStrongest(
    skills,
    dirs,
    (entry) => entry.skill.name
  );

  return {
    winners: kept.map((entry) => entry.skill),
    shadowed: dropped.map(({ entry, keeper }) => ({
      skill: entry.skill,
      winner: keeper.skill,
    })),
  };
}

/** Keeps one skill per file: two directories can point at the same SKILL.md. */
function dedupeByLocation(
  skills: readonly SkillInfo[],
  dirs: readonly string[]
): SkillInfo[] {
  const { kept } = keepStrongest(skills, dirs, (entry) => entry.skill.location);
  const winners = new Set(kept.map((entry) => entry.skill));

  return skills.filter((skill) => winners.has(skill));
}

export type SkillManagerOptions = {
  dirs: readonly string[];
};

export class SkillManager {
  dirs: readonly string[];

  skills: SkillInfo[];

  /**
   * Problems that belong to the last scan rather than to one skill, such as a
   * file that produced no skill. `scan` replaces this list.
   */
  scanDiagnostics: SkillDiagnostic[] = [];

  constructor(options: SkillManagerOptions) {
    this.dirs = options.dirs;
    this.skills = [];
  }

  /** 用已经加载好的技能构造 manager，避免再扫一遍文件系统。 */
  static fromSkills(
    skills: readonly SkillInfo[],
    options: SkillManagerOptions
  ): SkillManager {
    const manager = new SkillManager(options);
    manager.skills = [...skills];
    return manager;
  }

  async loadSkills(input: string | SkillScanOptions) {
    this.skills = await this.scan(input);
  }

  async scan(input: string | SkillScanOptions): Promise<SkillInfo[]> {
    const options: SkillScanOptions =
      typeof input === "string" ? { projectDir: input } : input;
    const globalMode = options.globalMode ?? "all";
    const selectedGlobal =
      globalMode === "selected" ? new Set(options.globalNames) : undefined;

    type ScanLevel = {
      category: SkillCategory;
      pattern: string;
      roots: readonly { dir: string; root: string }[];
      allowedNames?: ReadonlySet<string>;
      excludedNames?: ReadonlySet<string>;
    };

    const levels: ScanLevel[] = [];

    if (globalMode !== "none") {
      const excludedGlobal =
        options.disabledGlobalNames && options.disabledGlobalNames.length > 0
          ? new Set(options.disabledGlobalNames)
          : undefined;
      levels.push({
        category: "global",
        pattern: SKILL_PATTERN,
        roots: getGlobalResourceRoots(this.dirs, options.homeDir),
        allowedNames: selectedGlobal,
        excludedNames: excludedGlobal,
      });
    }

    if (options.botSkillsDir && existsSync(options.botSkillsDir)) {
      levels.push({
        category: "bot",
        pattern: BOT_SKILL_PATTERN,
        roots: [{ dir: "skills", root: options.botSkillsDir }],
      });
    }

    if (options.scanProject !== false && options.projectDir) {
      levels.push({
        category: "project",
        pattern: SKILL_PATTERN,
        roots: getProjectResourceRoots(options.projectDir, this.dirs),
      });
    }

    const skills: SkillInfo[] = [];
    const scanDiagnostics: SkillDiagnostic[] = [];
    this.scanDiagnostics = scanDiagnostics;
    const maxSkillFiles = options.maxSkillFiles ?? DEFAULT_MAX_SKILL_FILES;
    let read = 0;
    let truncated = false;

    for (const level of levels) {
      for (const { dir, root } of level.roots) {
        // A root may be a link: this repository links `.claude` to `.agents`.
        // The scan follows it here, once, and never below the root, so a link
        // loop costs nothing and the same file can still arrive twice.
        //
        // `.gitignore` is not a filter. This repository ignores
        // `/.agents/skills/*` on purpose, and a scan that honoured that rule
        // would hide the skills it must load.
        const scanRoot = resolveRoot(root);
        let matches: string[] = [];
        try {
          matches = await glob(level.pattern, {
            cwd: scanRoot,
            absolute: true,
            nodir: true,
            follow: false,
            dot: true,
            ignore: NEVER_SCANNED,
            realpath: true,
          });
        } catch (error) {
          console.warn("[skill.scan] Failed to glob skill files:", root, error);
          continue;
        }

        for (const location of matches) {
          // glob reports the real path, and the root above may be a link, so
          // the depth is measured from the root it actually read.
          const inside = path.relative(scanRoot, location);
          if (
            inside.startsWith("..") ||
            inside.split(path.sep).length > MAX_SKILL_DEPTH
          ) {
            continue;
          }
          if (read >= maxSkillFiles) {
            if (!truncated) {
              truncated = true;
              scanDiagnostics.push({
                code: "scan-truncated",
                detail: scanRoot,
              });
            }
            break;
          }
          read += 1;

          let source: string;
          try {
            source = await readFile(location, "utf-8");
          } catch (error) {
            console.warn(
              "[skill.scan] Failed to read skill file:",
              location,
              error
            );
            continue;
          }

          const result = parseSkillSource(source);
          if (!result) {
            console.warn("[skill.scan] Failed to parse skill file:", location);
            scanDiagnostics.push({
              code: "unparsable-front-matter",
              detail: location,
            });
            continue;
          }

          const { parsed, recovered } = result;
          const metadata = toMetadata(parsed.data);
          const directory = path.basename(path.dirname(location));
          const declaredName = getStringField(metadata.name);
          const name = declaredName ?? directory;

          if (level.allowedNames && !level.allowedNames.has(name)) {
            continue;
          }
          if (level.excludedNames?.has(name)) {
            continue;
          }

          const description = getStringField(metadata.description) ?? "";

          skills.push({
            // A skill is identified by its front matter name, or by the
            // directory it lives in when the field is missing.
            name,
            description,
            location,
            dir,
            content: parsed.content,
            category: level.category,
            metadata,
            source: "filesystem",
            diagnostics: diagnosticsFor({
              description,
              declaredName,
              directory,
              recovered,
            }),
          });
        }
        if (truncated) {
          break;
        }
      }
      if (truncated) {
        break;
      }
    }

    const deduped = dedupeByLocation(skills, this.dirs);
    for (const { skill, winner } of pickWinners(deduped, this.dirs).shadowed) {
      scanDiagnostics.push({
        code: "shadowed",
        name: skill.name,
        detail: winner.location,
      });
    }

    return deduped;
  }

  query(filters?: { name?: string; category?: SkillCategory }): SkillInfo[] {
    let results = [...this.skills];

    const name = filters?.name;
    if (name) {
      results = results.filter((skill) =>
        skill.name.toLowerCase().includes(name.toLowerCase())
      );
    }

    if (filters?.category) {
      results = results.filter((skill) => skill.category === filters.category);
    }

    return results;
  }

  getByName(name: string): SkillInfo | undefined {
    return this.listUserAvailableSkills().find((skill) => skill.name === name);
  }

  listAll(): SkillInfo[] {
    return this.skills;
  }

  /**
   * Every skill the user can reach, one per name. A project skill shadows the
   * global skill of the same name; within one level an earlier directory
   * shadows a later one. Names are compared exactly, so case matters. The
   * result is the strongest-first snapshot of `skills`, not a copy.
   */
  listUserAvailableSkills(): SkillInfo[] {
    return pickWinners(this.skills, this.dirs).winners;
  }

  /**
   * The subset the model is offered: the skills a user can reach minus those
   * that opt out with `disable-model-invocation` and those that carry no
   * description. A description is the only reason the model has to reach for a
   * skill, so a skill without one would take context and earn nothing.
   */
  listModelAvailableSkills(): SkillInfo[] {
    return this.listUserAvailableSkills().filter(
      (skill) =>
        !skill.metadata["disable-model-invocation"] && skill.description !== ""
    );
  }

  /**
   * The block that lists the skills the model may load, or nothing when there
   * are none to offer.
   *
   * A description is one line: it says when to reach for the skill, not how to
   * do the work. The line below it exists so the model loads the skill instead
   * of acting on the title.
   */
  promptBlock(): string {
    const skills = this.listModelAvailableSkills();
    if (skills.length === 0) {
      return "";
    }

    return [
      "## Available Skills",
      "",
      "A description is a summary: load the skill with load-skill before you follow it.",
      "",
      ...skills.map((skill) => `- **${skill.name}**: ${skill.description}`),
    ].join("\n");
  }
}
