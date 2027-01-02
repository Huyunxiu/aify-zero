import { existsSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

import type {
  BotGlobalSkillsMode,
  SkillDiagnostic,
} from "@workspace/agent-client";
import type { Sandbox } from "@workspace/sandbox";
import { glob } from "glob";

import {
  getGlobalResourceRoots,
  getProjectResourceRoots,
} from "../resource-dirs";
import { parseSkillDocument } from "./front-matter";
import type { SkillCategory, SkillInfo, SkillOrigin } from "./skill-types";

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
  /** Session Sandbox used to scan Project skills without touching Brain host disk. */
  sandbox?: Sandbox;
  /** How many SKILL.md files this scan may read. Defaults to 2000. */
  maxSkillFiles?: number;
};

const WINDOWS_ABSOLUTE_PATH = /^([A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/u;

function pathApiFor(targetPath: string) {
  return WINDOWS_ABSOLUTE_PATH.test(targetPath) ? path.win32 : path.posix;
}

async function scanProjectSkillRootViaSandbox(
  sandbox: Sandbox,
  root: string
): Promise<{ readonly scanRoot: string; readonly matches: string[] }> {
  const api = pathApiFor(root);
  const scanRoot =
    sandbox.realpath === undefined
      ? api.normalize(root)
      : await sandbox.realpath(root).catch(() => api.normalize(root));
  const skillsRoot = api.join(scanRoot, "skills");
  const matches: string[] = [];

  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries;
    try {
      entries = await sandbox.readdir(dir);
    } catch {
      return;
    }

    const sorted = entries.toSorted((a, b) => a.name.localeCompare(b.name));
    for (const entry of sorted) {
      if (entry.name === "node_modules" || entry.name === ".git") {
        continue;
      }
      const fullPath = api.join(dir, entry.name);
      if (entry.isDirectory) {
        if (!entry.isSymbolicLink && depth < MAX_SKILL_DEPTH) {
          await walk(fullPath, depth + 1);
        }
        continue;
      }
      if (entry.isFile && entry.name === "SKILL.md") {
        const canonical =
          sandbox.realpath === undefined
            ? fullPath
            : await sandbox.realpath(fullPath).catch(() => fullPath);
        matches.push(canonical);
      }
    }
  };

  await walk(skillsRoot, 2);
  return { scanRoot, matches };
}

/** The real path of a resource root, or the root itself when it does not exist. */
function resolveRoot(root: string): string {
  try {
    return realpathSync(root);
  } catch {
    return root;
  }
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

function effectiveSkillOrigin(skill: SkillInfo): SkillOrigin {
  if (skill.origin !== undefined) {
    return skill.origin;
  }
  return skill.category === "builtin" || skill.source === "builtin"
    ? "builtin"
    : "host";
}

function isManagedOrigin(origin: SkillOrigin): origin is "plugin" | "registry" {
  return origin === "plugin" || origin === "registry";
}

function standaloneShortName(canonicalId: string): string {
  const parts = canonicalId.split("/");
  return parts.at(-1) ?? canonicalId;
}

function managedAliasesFor(skill: SkillInfo, bareName: string): string[] {
  const pkg = skill.packageIdentity;
  if (pkg === undefined) {
    return [];
  }
  if (pkg.kind === "plugin") {
    return [
      ...new Set([
        `${pkg.pluginName}:${bareName}`,
        `${pkg.canonicalId}:${bareName}`,
      ]),
    ];
  }
  const shortName = standaloneShortName(pkg.canonicalId);
  return shortName === bareName
    ? [...new Set([pkg.canonicalId, `${pkg.canonicalId}:${bareName}`])]
    : [`${pkg.canonicalId}:${bareName}`];
}

function preferredDisambiguatedName(
  skill: SkillInfo,
  bareName: string,
  duplicatePluginNames: ReadonlySet<string>
): string {
  const pkg = skill.packageIdentity;
  if (pkg === undefined) {
    return `${skill.dir}:${bareName}`;
  }
  if (pkg.kind === "plugin") {
    return duplicatePluginNames.has(pkg.pluginName)
      ? `${pkg.canonicalId}:${bareName}`
      : `${pkg.pluginName}:${bareName}`;
  }
  const shortName = standaloneShortName(pkg.canonicalId);
  return shortName === bareName
    ? pkg.canonicalId
    : `${pkg.canonicalId}:${bareName}`;
}

function canonicalDisambiguatedName(
  skill: SkillInfo,
  bareName: string
): string {
  const pkg = skill.packageIdentity;
  if (pkg === undefined) {
    return `${skill.dir}:${bareName}`;
  }
  return `${pkg.canonicalId}:${bareName}`;
}

/**
 * Single authority resolving active Skills across `host`, `plugin`, `registry`, and `builtin`:
 *
 * - `host` (`project > bot > global`) actively shadows any `host`, `plugin`, `registry`, or
 *   `builtin` skill at the same or lower scope; shadowed skills disappear completely from both
 *   `Available Skills` and `load-skill`.
 * - Any non-`builtin` origin shadows `builtin`.
 * - Distinct managed packages (`plugin` / `registry`) never silently shadow each other, even
 *   across scopes; collisions coexist via deterministic prefix disambiguation.
 * - A higher-scope managed skill colliding with a lower-scope `host` skill (e.g. `project`
 *   plugin vs `operator host`) also coexists: `host` keeps bare `<skillName>` and the managed
 *   skill receives its disambiguated prefix.
 */
export function resolveSkillCatalog(
  rawSkills: readonly SkillInfo[],
  dirs: readonly string[] = SKILL_DIRS
): {
  winners: SkillInfo[];
  shadowed: { skill: SkillInfo; winner: SkillInfo }[];
  disambiguated: { skill: SkillInfo; originalName: string }[];
} {
  const deduped = dedupeByLocation(rawSkills, dirs);
  const byBareName = new Map<string, SkillInfo[]>();

  // Track active plugin canonicalIds per pluginName across the whole skill set so two
  // active plugins sharing `pluginName` escalate to `<canonicalId>:<skillName>`.
  const canonicalIdsByPluginName = new Map<string, Set<string>>();
  for (const skill of deduped) {
    const bareName = skill.originalName ?? skill.name;
    const list = byBareName.get(bareName) ?? [];
    list.push(skill);
    byBareName.set(bareName, list);

    if (skill.packageIdentity?.kind === "plugin") {
      const set =
        canonicalIdsByPluginName.get(skill.packageIdentity.pluginName) ??
        new Set<string>();
      set.add(skill.packageIdentity.canonicalId);
      canonicalIdsByPluginName.set(skill.packageIdentity.pluginName, set);
    }
  }

  const duplicatePluginNames = new Set<string>();
  for (const [pluginName, ids] of canonicalIdsByPluginName.entries()) {
    if (ids.size > 1) {
      duplicatePluginNames.add(pluginName);
    }
  }

  const winners: SkillInfo[] = [];
  const shadowed: { skill: SkillInfo; winner: SkillInfo }[] = [];
  const disambiguated: { skill: SkillInfo; originalName: string }[] = [];

  for (const [bareName, group] of byBareName.entries()) {
    const hostSkills: SkillInfo[] = [];
    const managedSkills: SkillInfo[] = [];
    const builtinSkills: SkillInfo[] = [];

    for (const skill of group) {
      const origin = effectiveSkillOrigin(skill);
      if (origin === "host") {
        hostSkills.push(skill);
      } else if (isManagedOrigin(origin)) {
        managedSkills.push(skill);
      } else {
        builtinSkills.push(skill);
      }
    }

    // 1. Resolve strongest `host` skill (project > bot > global > priority > dirs > location).
    let hostWinner: SkillInfo | undefined;
    if (hostSkills.length > 0) {
      const rankedHost = keepStrongest(hostSkills, dirs, () => bareName);
      hostWinner = rankedHost.kept[0]?.skill;
      for (const dropped of rankedHost.dropped) {
        shadowed.push({
          skill: dropped.entry.skill,
          winner: dropped.keeper.skill,
        });
      }
    }

    // 2. Deduplicate managed skills from the same canonicalId, keeping strongest.
    const managedByCanonical = keepStrongest(
      managedSkills,
      dirs,
      (entry) =>
        entry.skill.packageIdentity?.canonicalId ?? entry.skill.location
    );
    for (const dropped of managedByCanonical.dropped) {
      shadowed.push({
        skill: dropped.entry.skill,
        winner: dropped.keeper.skill,
      });
    }

    // 3. Apply `host` active override to same-or-lower scope managed skills.
    const survivingManaged: SkillInfo[] = [];
    for (const entry of managedByCanonical.kept) {
      const managed = entry.skill;
      if (
        hostWinner !== undefined &&
        categoryRank(hostWinner.category) <= categoryRank(managed.category)
      ) {
        shadowed.push({ skill: managed, winner: hostWinner });
        continue;
      }
      survivingManaged.push(managed);
    }

    // 4. Builtin yields to any surviving host or managed skill.
    if (hostWinner !== undefined || survivingManaged.length > 0) {
      const builtinWinner = hostWinner ?? survivingManaged[0]!;
      for (const builtin of builtinSkills) {
        shadowed.push({ skill: builtin, winner: builtinWinner });
      }
    } else if (builtinSkills.length > 0) {
      const rankedBuiltin = keepStrongest(builtinSkills, dirs, () => bareName);
      const winner = rankedBuiltin.kept[0]?.skill;
      if (winner) {
        winners.push(winner);
      }
      for (const dropped of rankedBuiltin.dropped) {
        shadowed.push({
          skill: dropped.entry.skill,
          winner: dropped.keeper.skill,
        });
      }
    }

    if (hostWinner !== undefined) {
      winners.push(hostWinner);
    }

    if (survivingManaged.length === 0) {
      continue;
    }

    // 5. Single uncontested managed skill keeps bare `<skillName>` plus qualified aliases.
    if (survivingManaged.length === 1 && hostWinner === undefined) {
      const only = survivingManaged[0]!;
      const aliases = managedAliasesFor(only, bareName);
      winners.push(
        aliases.length > 0 ? { ...only, qualifiedNames: aliases } : only
      );
      continue;
    }

    // 6. Collision across distinct managed packages (or with lower-scope host): auto-disambiguate.
    const proposed = survivingManaged.map((skill) => ({
      skill,
      name: preferredDisambiguatedName(skill, bareName, duplicatePluginNames),
    }));
    const nameCounts = new Map<string, number>();
    for (const item of proposed) {
      nameCounts.set(item.name, (nameCounts.get(item.name) ?? 0) + 1);
    }

    for (const item of proposed) {
      const resolvedName =
        (nameCounts.get(item.name) ?? 0) > 1 ||
        (hostWinner !== undefined && item.name === hostWinner.name)
          ? canonicalDisambiguatedName(item.skill, bareName)
          : item.name;
      const canonicalAlias = canonicalDisambiguatedName(item.skill, bareName);
      const qualifiedNames = [...new Set([resolvedName, canonicalAlias])];
      const nextDiagnostics: SkillDiagnostic[] = [
        ...(item.skill.diagnostics ?? []),
        { code: "disambiguated", name: resolvedName, detail: bareName },
      ];
      const resolvedSkill: SkillInfo = {
        ...item.skill,
        name: resolvedName,
        originalName: bareName,
        qualifiedNames,
        diagnostics: nextDiagnostics,
      };
      winners.push(resolvedSkill);
      disambiguated.push({ skill: resolvedSkill, originalName: bareName });
    }
  }

  winners.sort((a, b) => {
    const rankCmp = compareSkills(
      { skill: a, rank: skillRank(a, dirs) },
      { skill: b, rank: skillRank(b, dirs) }
    );
    return rankCmp !== 0 ? rankCmp : a.name.localeCompare(b.name);
  });

  return { winners, shadowed, disambiguated };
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
      const projectApi = pathApiFor(options.projectDir);
      levels.push({
        category: "project",
        pattern: SKILL_PATTERN,
        roots:
          options.sandbox === undefined
            ? getProjectResourceRoots(options.projectDir, this.dirs)
            : this.dirs.map((dir) => ({
                dir,
                root: projectApi.join(options.projectDir!, dir),
              })),
      });
    }

    const skills: SkillInfo[] = [];
    const scanDiagnostics: SkillDiagnostic[] = [];
    this.scanDiagnostics = scanDiagnostics;
    const maxSkillFiles = options.maxSkillFiles ?? DEFAULT_MAX_SKILL_FILES;
    let read = 0;
    let truncated = false;

    for (const level of levels) {
      const useSandbox =
        level.category === "project" && options.sandbox !== undefined;
      for (const { dir, root } of level.roots) {
        // A root may be a link: this repository links `.claude` to `.agents`.
        // The scan follows it here, once, and never below the root, so a link
        // loop costs nothing and the same file can still arrive twice.
        //
        // `.gitignore` is not a filter. This repository ignores
        // `/.agents/skills/*` on purpose, and a scan that honoured that rule
        // would hide the skills it must load.
        const api = useSandbox ? pathApiFor(root) : path;
        let scanRoot: string;
        let matches: string[] = [];
        if (useSandbox) {
          const scanned = await scanProjectSkillRootViaSandbox(
            options.sandbox!,
            root
          );
          ({ scanRoot } = scanned);
          ({ matches } = scanned);
        } else {
          scanRoot = resolveRoot(root);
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
            console.warn(
              "[skill.scan] Failed to glob skill files:",
              root,
              error
            );
            continue;
          }
        }

        for (const location of matches) {
          // glob reports the real path, and the root above may be a link, so
          // the depth is measured from the root it actually read.
          const inside = api.relative(scanRoot, location);
          if (
            inside.startsWith("..") ||
            inside.split(api.sep).length > MAX_SKILL_DEPTH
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
            source = useSandbox
              ? await options.sandbox!.readFile(location)
              : await readFile(location, "utf-8");
          } catch (error) {
            console.warn(
              "[skill.scan] Failed to read skill file:",
              location,
              error
            );
            continue;
          }

          const directory = api.basename(api.dirname(location));
          const document = parseSkillDocument(source, directory);
          if (!document) {
            console.warn("[skill.scan] Failed to parse skill file:", location);
            scanDiagnostics.push({
              code: "unparsable-front-matter",
              detail: location,
            });
            continue;
          }

          if (level.allowedNames && !level.allowedNames.has(document.name)) {
            continue;
          }
          if (level.excludedNames?.has(document.name)) {
            continue;
          }

          skills.push({
            // A skill is identified by its front matter name, or by the
            // directory it lives in when the field is missing.
            name: document.name,
            description: document.description,
            location,
            dir,
            content: document.content,
            category: level.category,
            metadata: document.metadata,
            source: "filesystem",
            ...(document.diagnostics === undefined
              ? {}
              : { diagnostics: document.diagnostics }),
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
    for (const { skill, winner } of resolveSkillCatalog(deduped, this.dirs)
      .shadowed) {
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
    const available = this.listUserAvailableSkills();
    const direct = available.find((skill) => skill.name === name);
    if (direct !== undefined) {
      return direct;
    }
    // Accept fully qualified names (`<pluginName>:<skillName>` / `<canonicalId>:<skillName>` / `<canonicalId>`)
    // ONLY for active un-shadowed managed skills in `available` (never shadowed skills).
    const aliasMatches = available.filter((skill) =>
      skill.qualifiedNames?.includes(name)
    );
    return aliasMatches.length === 1 ? aliasMatches[0] : undefined;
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
    return resolveSkillCatalog(this.skills, this.dirs).winners;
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
