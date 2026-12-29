import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  FileSystemSkillSource,
  loadSkillManager,
} from "../../src/resources/load-skills.js";
import { SkillManager } from "../../src/skill/skill-manager.js";
import type { SkillCategory, SkillInfo } from "../../src/skill/skill-types.js";

const DIRS = [".agents"];

const writeHomeSkill = async (
  homeDir: string,
  dir: string,
  skillDir: string,
  source: string
) => {
  const location = path.join(homeDir, dir, "skills", skillDir, "SKILL.md");
  await mkdir(path.dirname(location), { recursive: true });
  await writeFile(location, source);
};

/** Writes a SKILL.md into `.agents/skills/<skillDir>/` of the projectDir. */
const writeSkill = async (
  projectDir: string,
  skillDir: string,
  source: string
) => {
  const location = path.join(
    projectDir,
    ".agents",
    "skills",
    skillDir,
    "SKILL.md"
  );
  await mkdir(path.dirname(location), { recursive: true });
  await writeFile(location, source);
};

/**
 * Scans the projectDir only: `scan` walks the real home directory too, and the
 * skills living there are none of this test's business.
 */
const scanProjectDir = async (projectDir: string): Promise<SkillInfo[]> => {
  const manager = new SkillManager({ dirs: DIRS });
  const skills = await manager.scan(projectDir);
  return skills.filter((skill) => skill.location.startsWith(projectDir));
};

/** The directories that decide precedence, in the order they are searched. */
const ALL_DIRS = [".aify-studio", ".agents"];

/**
 * A skill shaped the way `scan` hands it over, for the tests that build their
 * own set instead of scanning one: the global level is pinned to `homedir()`,
 * so a project-over-global shadowing cannot be set up on a temp projectDir.
 */
const makeSkill = (
  name: string,
  category: SkillCategory,
  dir: string,
  metadata: Record<string, unknown> = {}
): SkillInfo => ({
  name,
  description: `${name} description`,
  location: `${category}/${dir}/skills/${name}/SKILL.md`,
  dir,
  content: "",
  category,
  metadata,
  source: "filesystem",
});

/** A manager holding the given skills, as if they had just been scanned. */
const managerWith = (...skills: SkillInfo[]): SkillManager => {
  const manager = new SkillManager({ dirs: ALL_DIRS });
  manager.skills = skills;
  return manager;
};

const makeManagedSkill = (input: {
  name: string;
  kind: "plugin" | "registry";
  canonicalId: string;
  pluginName: string;
  category?: Exclude<SkillCategory, "builtin">;
}): SkillInfo => ({
  name: input.name,
  description: `${input.canonicalId} ${input.name}`,
  location: `/plugins/${input.canonicalId}/skills/${input.name}/SKILL.md`,
  dir: `${input.kind}:${input.canonicalId}`,
  content: `# ${input.canonicalId} ${input.name}`,
  category: input.category ?? "global",
  metadata: {},
  source: "filesystem",
  origin: input.kind,
  packageIdentity: {
    kind: input.kind,
    canonicalId: input.canonicalId,
    pluginName: input.pluginName,
  },
});

describe(SkillManager, () => {
  let projectDir = "";

  beforeEach(async () => {
    projectDir = await realpath(
      await mkdtemp(path.join(tmpdir(), "skill-manager-"))
    );
  });

  afterEach(async () => {
    await rm(projectDir, { recursive: true, force: true });
  });

  describe("scan bounds", () => {
    test("should not read a skill inside node_modules", async () => {
      await writeSkill(projectDir, "real", "---\nname: real\n---\nBody\n");
      const hidden = path.join(
        projectDir,
        ".agents",
        "skills",
        "real",
        "node_modules",
        "vendored",
        "SKILL.md"
      );
      await mkdir(path.dirname(hidden), { recursive: true });
      await writeFile(hidden, "---\nname: vendored\n---\nBody\n");

      const scanned = await scanProjectDir(projectDir);
      const names = scanned.map((skill) => skill.name);

      expect(names).toStrictEqual(["real"]);
    });

    test("should read one file once when two directories point at it", async () => {
      await writeSkill(projectDir, "shared", "---\nname: shared\n---\nBody\n");
      // The link is the directory, the way this repository links `.claude`.
      await symlink(
        path.join(projectDir, ".agents"),
        path.join(projectDir, ".claude")
      );

      const manager = new SkillManager({ dirs: [".agents", ".claude"] });
      const skills = await manager.scan(projectDir);

      expect(
        skills.filter((skill) => skill.location.startsWith(projectDir))
      ).toHaveLength(1);
      expect(skills[0]?.dir).toBe(".agents");
    });

    test("should read a skill whose resource root is a link", async () => {
      // ~/.agents may point at a dotfiles checkout. glob reports the real
      // path, so a depth measured from the link itself drops every skill.
      const elsewhere = path.join(projectDir, "dotfiles", "agents");
      const location = path.join(elsewhere, "skills", "linked", "SKILL.md");
      await mkdir(path.dirname(location), { recursive: true });
      await writeFile(location, "---\nname: linked\n---\nBody\n");
      await symlink(elsewhere, path.join(projectDir, ".agents"));

      const manager = new SkillManager({ dirs: DIRS });
      const skills = await manager.scan({ projectDir, globalMode: "none" });

      expect(skills.map((skill) => skill.name)).toStrictEqual(["linked"]);
    });

    test("should read a skill that only .claude holds", async () => {
      const location = path.join(
        projectDir,
        ".claude",
        "skills",
        "claude-only",
        "SKILL.md"
      );
      await mkdir(path.dirname(location), { recursive: true });
      await writeFile(location, "---\nname: claude-only\n---\nBody\n");

      const manager = new SkillManager({ dirs: [".agents", ".claude"] });
      const skills = await manager.scan({ projectDir, globalMode: "none" });

      expect(skills.map((skill) => skill.name)).toStrictEqual(["claude-only"]);
      expect(skills[0]?.dir).toBe(".claude");
    });

    test("should ignore a skill deeper than the scan bound", async () => {
      const deep = path.join(
        projectDir,
        ".agents",
        "skills",
        "one",
        "two",
        "three",
        "four",
        "SKILL.md"
      );
      await mkdir(path.dirname(deep), { recursive: true });
      await writeFile(deep, "---\nname: deep\n---\nBody\n");

      const manager = new SkillManager({ dirs: DIRS });
      const skills = await manager.scan({ projectDir, globalMode: "none" });

      expect(skills).toStrictEqual([]);
    });

    test("should record a name that two skills share", async () => {
      await writeSkill(projectDir, "one", "---\nname: dup\n---\nBody\n");
      await writeSkill(projectDir, "two", "---\nname: dup\n---\nBody\n");

      const manager = new SkillManager({ dirs: DIRS });
      await manager.loadSkills(projectDir);

      expect(manager.scanDiagnostics).toContainEqual({
        code: "shadowed",
        name: "dup",
        detail: path.join(projectDir, ".agents", "skills", "one", "SKILL.md"),
      });
    });

    test("should stop at the file cap and say so", async () => {
      for (const name of ["a", "b", "c"]) {
        await writeSkill(projectDir, name, `---\nname: ${name}\n---\nBody\n`);
      }

      const manager = new SkillManager({ dirs: DIRS });
      await manager.loadSkills({
        projectDir,
        globalMode: "none",
        maxSkillFiles: 2,
      });

      expect(manager.skills).toHaveLength(2);
      expect(manager.scanDiagnostics).toContainEqual(
        expect.objectContaining({ code: "scan-truncated" })
      );
    });
  });

  describe("scan", () => {
    test("should keep every front matter field as metadata", async () => {
      await writeSkill(
        projectDir,
        "vercel-react-best-practices",
        [
          "---",
          "name: vercel-react-best-practices",
          "description: React and Next.js performance rules.",
          "license: MIT",
          "allowed-tools: Read, Grep",
          "user-invocable: false",
          "metadata:",
          "  author: vercel",
          '  version: "1.0.0"',
          "---",
          "",
          "# Body",
          "",
        ].join("\n")
      );

      const [skill] = await scanProjectDir(projectDir);

      expect(skill).toMatchObject({
        name: "vercel-react-best-practices",
        description: "React and Next.js performance rules.",
        dir: ".agents",
        category: "project",
        content: "\n# Body\n",
      });
      expect(skill?.metadata).toStrictEqual({
        name: "vercel-react-best-practices",
        description: "React and Next.js performance rules.",
        license: "MIT",
        "allowed-tools": "Read, Grep",
        "user-invocable": false,
        metadata: { author: "vercel", version: "1.0.0" },
      });
    });

    test("should fall back to the skill directory name", async () => {
      await writeSkill(
        projectDir,
        "plain",
        "---\ndescription: No name here.\n---\nBody\n"
      );

      const [skill] = await scanProjectDir(projectDir);

      expect(skill?.name).toBe("plain");
      expect(skill?.description).toBe("No name here.");
    });

    test("should load a skill without front matter", async () => {
      await writeSkill(projectDir, "bare", "# Just a body\n");

      const [skill] = await scanProjectDir(projectDir);

      expect(skill).toMatchObject({
        name: "bare",
        description: "",
        metadata: {},
      });
    });

    test("should ignore front matter that is not a mapping", async () => {
      await writeSkill(projectDir, "scalar", "---\n42\n---\nBody\n");

      const [skill] = await scanProjectDir(projectDir);

      expect(skill?.name).toBe("scalar");
      expect(skill?.metadata).toStrictEqual({});
    });

    test("should collapse one name found in two directories to the earlier one", async () => {
      const dirs = [".aify-studio", ".agents"];
      const write = async (dir: string, description: string) => {
        const location = path.join(
          projectDir,
          dir,
          "skills",
          "dup",
          "SKILL.md"
        );
        await mkdir(path.dirname(location), { recursive: true });
        await writeFile(
          location,
          `---\nname: dup\ndescription: ${description}\n---\nBody\n`
        );
      };
      await write(".aify-studio", "From .aify-studio.");
      await write(".agents", "From .agents.");

      const manager = new SkillManager({ dirs });
      await manager.loadSkills(projectDir);
      const skills = manager
        .listUserAvailableSkills()
        .filter((skill) => skill.location.startsWith(projectDir));

      expect(skills).toHaveLength(1);
      expect(skills[0]?.dir).toBe(".aify-studio");
      expect(skills[0]?.description).toBe("From .aify-studio.");
    });
  });

  describe("diagnostics", () => {
    const COLON_SKILL = [
      "---",
      "name: colon",
      "description: Use this skill when: the user asks about PDFs",
      "---",
      "Body",
    ].join("\n");

    test("should read a description that holds an unquoted colon", async () => {
      await writeSkill(projectDir, "colon", COLON_SKILL);

      const [skill] = await scanProjectDir(projectDir);

      expect(skill?.description).toBe(
        "Use this skill when: the user asks about PDFs"
      );
      expect(skill?.content).toBe("Body");
    });

    test("should mark a skill whose front matter needed repair", async () => {
      await writeSkill(projectDir, "colon", COLON_SKILL);

      const [skill] = await scanProjectDir(projectDir);

      expect(skill?.diagnostics).toContainEqual({
        code: "front-matter-recovered",
      });
    });

    test("should skip a file whose front matter cannot be repaired", async () => {
      await writeSkill(
        projectDir,
        "broken",
        "---\nname: broken\ndescription: [unclosed\n---\nBody\n"
      );

      await expect(scanProjectDir(projectDir)).resolves.toStrictEqual([]);
    });

    test("should record the file that produced no skill", async () => {
      const location = path.join(
        projectDir,
        ".agents",
        "skills",
        "broken",
        "SKILL.md"
      );
      await writeSkill(
        projectDir,
        "broken",
        "---\nname: broken\ndescription: [unclosed\n---\nBody\n"
      );

      const manager = new SkillManager({ dirs: DIRS });
      await manager.loadSkills(projectDir);

      expect(manager.scanDiagnostics).toContainEqual({
        code: "unparsable-front-matter",
        detail: location,
      });
    });

    test("should report one file's parse failure on every scan", async () => {
      const location = path.join(
        projectDir,
        ".agents",
        "skills",
        "broken",
        "SKILL.md"
      );
      await writeSkill(
        projectDir,
        "broken",
        "---\nname: broken\ndescription: [unclosed\n---\nBody\n"
      );
      const failure = { code: "unparsable-front-matter", detail: location };

      const first = new SkillManager({ dirs: DIRS });
      await first.loadSkills(projectDir);
      const second = new SkillManager({ dirs: DIRS });
      await second.loadSkills(projectDir);

      expect(first.scanDiagnostics).toContainEqual(failure);
      expect(second.scanDiagnostics).toContainEqual(failure);
    });

    test("should record a skill with no description", async () => {
      await writeSkill(projectDir, "bare", "# Just a body\n");

      const [skill] = await scanProjectDir(projectDir);

      expect(skill?.diagnostics).toContainEqual({
        code: "missing-description",
      });
    });

    test("should record a name that differs from its directory", async () => {
      await writeSkill(
        projectDir,
        "directory",
        "---\nname: other\ndescription: Named elsewhere.\n---\nBody\n"
      );

      const [skill] = await scanProjectDir(projectDir);

      expect(skill?.name).toBe("other");
      expect(skill?.diagnostics).toContainEqual({
        code: "name-mismatch",
        detail: "directory",
      });
    });

    test("should carry no diagnostics for a clean skill", async () => {
      await writeSkill(
        projectDir,
        "clean",
        "---\nname: clean\ndescription: Fine.\n---\nBody\n"
      );

      const [skill] = await scanProjectDir(projectDir);

      expect(skill?.name).toBe("clean");
      expect(skill?.diagnostics).toBeUndefined();
    });
  });

  describe("promptBlock", () => {
    test("should leave a skill with no description out of the catalogue", async () => {
      await writeSkill(projectDir, "plain", "# Just a body\n");
      const manager = new SkillManager({ dirs: DIRS });
      await manager.loadSkills(projectDir);

      expect(manager.promptBlock()).not.toContain("**plain**");

      // A description is the only reason the model has to load a skill. A
      // person can still name the skill, so it stays available to them.
      expect(manager.getByName("plain")).toBeDefined();
    });

    test("should keep the line format of a plain list", () => {
      const manager = managerWith(makeSkill("alpha", "global", ".agents"), {
        ...makeSkill("plain", "global", ".agents"),
        description: "",
      });

      expect(manager.promptBlock()).toBe(
        [
          "## Available Skills",
          "",
          "A description is a summary: load the skill with load-skill before you follow it.",
          "",
          "- **alpha**: alpha description",
        ].join("\n")
      );
    });

    test("should list a shadowed skill once, from the project copy", () => {
      const manager = managerWith(
        makeSkill("dup", "global", ".agents"),
        makeSkill("dup", "project", ".agents")
      );

      const lines = manager
        .promptBlock()
        .split("\n")
        .filter((line) => line.startsWith("- "));

      expect(lines).toStrictEqual(["- **dup**: dup description"]);
    });

    test("should contribute nothing when every skill opts out", () => {
      const manager = managerWith(
        makeSkill("off", "global", ".agents", {
          "disable-model-invocation": true,
        })
      );

      expect(manager.promptBlock()).toBe("");
    });
  });

  describe("listUserAvailableSkills", () => {
    test("should let a project skill shadow the global one of the same name", () => {
      const globalSkill = makeSkill("dup", "global", ".aify-studio");
      const projectSkill = makeSkill("dup", "project", ".agents");

      // The project copy wins even from the last directory in the search order.
      expect(
        managerWith(globalSkill, projectSkill).listUserAvailableSkills()
      ).toStrictEqual([projectSkill]);
    });

    test("should let an earlier directory shadow a later one of the same level", () => {
      const earlier = makeSkill("dup", "global", ".aify-studio");
      const later = makeSkill("dup", "global", ".agents");

      expect(
        managerWith(later, earlier).listUserAvailableSkills()
      ).toStrictEqual([earlier]);
    });

    test("should let an earlier directory shadow a later one of a project", () => {
      const earlier = makeSkill("dup", "project", ".aify-studio");
      const later = makeSkill("dup", "project", ".agents");

      expect(
        managerWith(later, earlier).listUserAvailableSkills()
      ).toStrictEqual([earlier]);
    });

    test("should compare names exactly, so case separates two skills", () => {
      const upper = makeSkill("Foo", "global", ".agents");
      const lower = makeSkill("foo", "global", ".agents");

      const skills = managerWith(upper, lower).listUserAvailableSkills();

      expect(skills).toHaveLength(2);
      expect(skills).toStrictEqual(expect.arrayContaining([upper, lower]));
    });

    test("should keep every unique name, strongest first", () => {
      const globalSkill = makeSkill("alpha", "global", ".aify-studio");
      const projectSkill = makeSkill("beta", "project", ".agents");

      expect(
        managerWith(globalSkill, projectSkill).listUserAvailableSkills()
      ).toStrictEqual([projectSkill, globalSkill]);
    });

    test("should settle a full tie by location, not by scan order", () => {
      const one = {
        ...makeSkill("dup", "global", ".agents"),
        location: "global/.agents/skills/one/SKILL.md",
      };
      const two = {
        ...makeSkill("dup", "global", ".agents"),
        location: "global/.agents/skills/two/SKILL.md",
      };

      expect(managerWith(two, one).listUserAvailableSkills()).toStrictEqual([
        one,
      ]);
    });

    test("should return a skill whose directory is unknown to the manager", () => {
      const stray = makeSkill("stray", "global", ".elsewhere");

      expect(managerWith(stray).listUserAvailableSkills()).toStrictEqual([
        stray,
      ]);
    });
  });

  describe("listModelAvailableSkills", () => {
    test("should drop the skills that opt out or say nothing", () => {
      const open = makeSkill("open", "global", ".agents");
      const off = makeSkill("off", "global", ".agents", {
        "disable-model-invocation": true,
      });
      const falseBoolean = makeSkill("false-boolean", "global", ".agents", {
        "disable-model-invocation": false,
      });
      const falseString = makeSkill("false-string", "global", ".agents", {
        "disable-model-invocation": "false",
      });
      const userOnly = makeSkill("user-only", "global", ".agents", {
        "user-invocable": false,
      });
      const silent = {
        ...makeSkill("silent", "global", ".agents"),
        description: "",
      };

      const manager = managerWith(
        open,
        off,
        falseBoolean,
        falseString,
        userOnly,
        silent
      );
      const available = manager
        .listModelAvailableSkills()
        .map((skill) => skill.name)
        .toSorted();

      // A quoted "false" is truthy, which is how the front matter reads it.
      expect(available).toStrictEqual(["false-boolean", "open", "user-only"]);
      expect(manager.listUserAvailableSkills()).toHaveLength(6);
    });
  });

  describe("getByName", () => {
    test("should return the project skill that shadows a global one", () => {
      const globalSkill = makeSkill("dup", "global", ".agents");
      const projectSkill = makeSkill("dup", "project", ".agents");

      expect(managerWith(globalSkill, projectSkill).getByName("dup")).toBe(
        projectSkill
      );
    });

    test("should return nothing for an unknown name", () => {
      const manager = managerWith(makeSkill("alpha", "global", ".agents"));

      expect(manager.getByName("absent")).toBeUndefined();
    });
  });

  describe("bot layer and filtering", () => {
    test("should enforce precedence project > bot > global", () => {
      const globalSkill = makeSkill("shared", "global", ".aify-studio");
      const botSkill = makeSkill("shared", "bot", "skills");
      const projectSkill = makeSkill("shared", "project", ".agents");

      expect(
        managerWith(globalSkill, botSkill).listUserAvailableSkills()
      ).toStrictEqual([botSkill]);
      expect(
        managerWith(
          globalSkill,
          botSkill,
          projectSkill
        ).listUserAvailableSkills()
      ).toStrictEqual([projectSkill]);
    });

    test("should scan botSkillsDir, skip project when scanProject is false, and honor globalMode", async () => {
      const botSkillsDir = path.join(projectDir, "bot-skills");
      const botSkillPath = path.join(botSkillsDir, "reviewer", "SKILL.md");
      await mkdir(path.dirname(botSkillPath), { recursive: true });
      await writeFile(
        botSkillPath,
        "---\nname: reviewer\ndescription: Bot skill.\n---\n"
      );
      await writeSkill(
        projectDir,
        "proj-only",
        "---\nname: proj-only\ndescription: Project skill.\n---\n"
      );

      const manager = new SkillManager({ dirs: ALL_DIRS });
      const skills = await manager.scan({
        projectDir,
        scanProject: false,
        botSkillsDir,
        globalMode: "none",
      });

      expect(skills).toHaveLength(1);
      expect(skills[0]).toMatchObject({
        name: "reviewer",
        category: "bot",
        dir: "skills",
      });
    });

    test("should skip a missing botSkillsDir without failing", async () => {
      const manager = new SkillManager({ dirs: ALL_DIRS });
      const skills = await manager.scan({
        projectDir,
        scanProject: false,
        botSkillsDir: path.join(projectDir, "does-not-exist"),
        globalMode: "none",
      });

      expect(skills).toStrictEqual([]);
    });
  });

  describe("disabledGlobalNames", () => {
    test("excludes disabled global skills across all global directories while keeping others", async () => {
      const homeDir = path.join(projectDir, "home");
      await writeHomeSkill(
        homeDir,
        ".aify-studio",
        "alpha",
        "---\nname: alpha\ndescription: Global alpha primary.\n---\n"
      );
      await writeHomeSkill(
        homeDir,
        ".agents",
        "alpha",
        "---\nname: alpha\ndescription: Global alpha fallback.\n---\n"
      );
      await writeHomeSkill(
        homeDir,
        ".agents",
        "beta",
        "---\nname: beta\ndescription: Global beta.\n---\n"
      );

      const manager = new SkillManager({ dirs: ALL_DIRS });
      const skills = await manager.scan({
        homeDir,
        scanProject: false,
        globalMode: "all",
        disabledGlobalNames: ["alpha"],
      });

      expect(skills.map((skill) => skill.name)).toStrictEqual(["beta"]);
    });

    test("does not exclude Bot-private or Project skills of the same name", async () => {
      const homeDir = path.join(projectDir, "home");
      const botSkillsDir = path.join(projectDir, "bot-skills");
      await writeHomeSkill(
        homeDir,
        ".agents",
        "shared",
        "---\nname: shared\ndescription: Global shared.\n---\n"
      );
      const botSkillPath = path.join(botSkillsDir, "shared", "SKILL.md");
      await mkdir(path.dirname(botSkillPath), { recursive: true });
      await writeFile(
        botSkillPath,
        "---\nname: shared\ndescription: Bot shared.\n---\n"
      );
      await writeSkill(
        projectDir,
        "shared",
        "---\nname: shared\ndescription: Project shared.\n---\n"
      );

      const manager = new SkillManager({ dirs: ALL_DIRS });
      const botOnly = await manager.scan({
        homeDir,
        botSkillsDir,
        scanProject: false,
        globalMode: "all",
        disabledGlobalNames: ["shared"],
      });
      expect(botOnly).toHaveLength(1);
      expect(botOnly[0]).toMatchObject({
        name: "shared",
        category: "bot",
        description: "Bot shared.",
      });

      const withProject = await manager.scan({
        homeDir,
        projectDir,
        scanProject: true,
        globalMode: "all",
        disabledGlobalNames: ["shared"],
      });
      expect(withProject).toHaveLength(1);
      expect(withProject[0]).toMatchObject({
        name: "shared",
        category: "project",
        description: "Project shared.",
      });
    });

    test("falls back to Built-in Skill when a global override with the same name is disabled", async () => {
      const homeDir = path.join(projectDir, "home");
      const builtinSource = {
        load: () =>
          Promise.resolve<SkillInfo[]>([
            {
              name: "sample-builtin",
              description: "Built-in baseline.",
              location: "builtin://sample-builtin/SKILL.md",
              dir: "builtin",
              content: "Built-in body",
              category: "builtin",
              metadata: { name: "sample-builtin" },
              source: "builtin",
            },
          ]),
      };
      await writeHomeSkill(
        homeDir,
        ".agents",
        "sample-builtin",
        "---\nname: sample-builtin\ndescription: Custom global override.\n---\nCustom body\n"
      );

      const enabled = await loadSkillManager(
        [
          new FileSystemSkillSource({
            dirs: ALL_DIRS,
            homeDir,
            scanProject: false,
            globalMode: "all",
          }),
          builtinSource,
        ],
        { projectDir },
        ALL_DIRS
      );
      expect(enabled.getByName("sample-builtin")).toMatchObject({
        category: "global",
        description: "Custom global override.",
      });

      const disabled = await loadSkillManager(
        [
          new FileSystemSkillSource({
            dirs: ALL_DIRS,
            homeDir,
            scanProject: false,
            globalMode: "all",
            disabledGlobalNames: ["sample-builtin"],
          }),
          builtinSource,
        ],
        { projectDir },
        ALL_DIRS
      );
      expect(disabled.getByName("sample-builtin")).toMatchObject({
        category: "builtin",
        source: "builtin",
      });
    });
  });

  describe("managed plugin/registry precedence and auto-disambiguation", () => {
    test("host actively shadows same-or-lower scope managed skills with no qualified backdoor", () => {
      const hostGlobal = makeSkill("deploy", "global", ".agents");
      const pluginGlobal = makeManagedSkill({
        name: "deploy",
        kind: "plugin",
        canonicalId: "@acme/ops",
        pluginName: "ops",
        category: "global",
      });

      const manager = managerWith(hostGlobal, pluginGlobal);
      const listed = manager.listUserAvailableSkills();

      expect({
        count: listed.length,
        winnerLocation: listed[0]?.location,
        promptHasHost: manager.promptBlock().includes("- **deploy**:"),
        promptHasPlugin: manager.promptBlock().includes("ops:deploy"),
        bareLookup: manager.getByName("deploy")?.location,
        qualifiedBackdoor: manager.getByName("ops:deploy"),
        canonicalBackdoor: manager.getByName("@acme/ops:deploy"),
      }).toStrictEqual({
        count: 1,
        winnerLocation: hostGlobal.location,
        promptHasHost: true,
        promptHasPlugin: false,
        bareLookup: hostGlobal.location,
        qualifiedBackdoor: undefined,
        canonicalBackdoor: undefined,
      });
    });

    test("coexists when a higher-scope project plugin collides with a lower-scope operator host skill", () => {
      const hostGlobal = makeSkill("review", "global", ".agents");
      const projectPlugin = makeManagedSkill({
        name: "review",
        kind: "plugin",
        canonicalId: "@acme/team-review",
        pluginName: "team-review",
        category: "project",
      });

      const manager = managerWith(hostGlobal, projectPlugin);
      const names = manager
        .listUserAvailableSkills()
        .map((s) => s.name)
        .toSorted();

      expect({
        names,
        hostLookup: manager.getByName("review")?.location,
        pluginLookup: manager.getByName("team-review:review")?.location,
      }).toStrictEqual({
        names: ["review", "team-review:review"],
        hostLookup: hostGlobal.location,
        pluginLookup: projectPlugin.location,
      });
    });

    test("disambiguates two distinct plugins by <pluginName>:<skillName> and escalates duplicate pluginName to <canonicalId>:<skillName>", () => {
      const p1 = makeManagedSkill({
        name: "review",
        kind: "plugin",
        canonicalId: "@a/alpha",
        pluginName: "alpha",
      });
      const p2 = makeManagedSkill({
        name: "review",
        kind: "plugin",
        canonicalId: "@b/beta",
        pluginName: "beta",
      });

      const distinctMgr = managerWith(p1, p2);
      expect({
        names: distinctMgr
          .listUserAvailableSkills()
          .map((s) => s.name)
          .toSorted(),
        bare: distinctMgr.getByName("review"),
        shortA: distinctMgr.getByName("alpha:review")?.location,
        canonicalA: distinctMgr.getByName("@a/alpha:review")?.location,
      }).toStrictEqual({
        names: ["alpha:review", "beta:review"],
        bare: undefined,
        shortA: p1.location,
        canonicalA: p1.location,
      });

      // Two active plugins sharing the same pluginName escalate to <canonicalId>:<skillName>.
      const dup1 = makeManagedSkill({
        name: "review",
        kind: "plugin",
        canonicalId: "@ns1/shared",
        pluginName: "shared",
      });
      const dup2 = makeManagedSkill({
        name: "review",
        kind: "plugin",
        canonicalId: "@ns2/shared",
        pluginName: "shared",
      });

      const dupMgr = managerWith(dup1, dup2);
      expect({
        names: dupMgr
          .listUserAvailableSkills()
          .map((s) => s.name)
          .toSorted(),
        ambiguous: dupMgr.getByName("shared:review"),
        first: dupMgr.getByName("@ns1/shared:review")?.location,
        second: dupMgr.getByName("@ns2/shared:review")?.location,
      }).toStrictEqual({
        names: ["@ns1/shared:review", "@ns2/shared:review"],
        ambiguous: undefined,
        first: dup1.location,
        second: dup2.location,
      });
    });

    test("disambiguates standalone registry skills using <canonicalId> when short name matches and <canonicalId>:<skillName> otherwise", () => {
      const regMatching = makeManagedSkill({
        name: "pdf",
        kind: "registry",
        canonicalId: "@skills/pdf",
        pluginName: "pdf",
      });
      const regOther = makeManagedSkill({
        name: "pdf",
        kind: "registry",
        canonicalId: "@acme/doc-pack",
        pluginName: "doc-pack",
      });

      const manager = managerWith(regMatching, regOther);
      expect({
        names: manager
          .listUserAvailableSkills()
          .map((s) => s.name)
          .toSorted(),
        bare: manager.getByName("pdf"),
        matching: manager.getByName("@skills/pdf")?.location,
        other: manager.getByName("@acme/doc-pack:pdf")?.location,
      }).toStrictEqual({
        names: ["@acme/doc-pack:pdf", "@skills/pdf"],
        bare: undefined,
        matching: regMatching.location,
        other: regOther.location,
      });
    });

    test("uncontested managed skill keeps bare name and accepts qualified aliases in getByName", () => {
      const solo = makeManagedSkill({
        name: "lint",
        kind: "plugin",
        canonicalId: "@acme/quality",
        pluginName: "quality",
      });

      const manager = managerWith(solo);
      expect({
        names: manager.listUserAvailableSkills().map((s) => s.name),
        promptHasBare: manager.promptBlock().includes("- **lint**:"),
        bare: manager.getByName("lint")?.location,
        pluginQualified: manager.getByName("quality:lint")?.location,
        canonicalQualified: manager.getByName("@acme/quality:lint")?.location,
      }).toStrictEqual({
        names: ["lint"],
        promptHasBare: true,
        bare: solo.location,
        pluginQualified: solo.location,
        canonicalQualified: solo.location,
      });
    });
  });
});
