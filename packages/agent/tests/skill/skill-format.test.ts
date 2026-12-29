import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  listSkillResources,
  renderSkillContent,
  skillFileFrom,
} from "../../src/skill/format.js";

describe(renderSkillContent, () => {
  const skill = {
    name: "tdd",
    location: "/home/me/.agents/skills/tdd/SKILL.md",
    body: "# Test-Driven Development\n\nRed, green, repeat.",
  };

  test("should point relative paths at the skill directory", () => {
    const rendered = renderSkillContent(skill, []);
    const open = '<skill_content name="tdd">';

    expect(rendered.trimStart().startsWith(open)).toBeTruthy();
    expect(rendered).toContain("Skill directory: /home/me/.agents/skills/tdd");
    expect(rendered).toContain(
      "Relative paths in this skill resolve against that directory."
    );
    expect(rendered.trimEnd().endsWith("</skill_content>")).toBeTruthy();
  });

  test("should put the body directly after the opening tag", () => {
    const rendered = renderSkillContent(skill, []);

    expect(rendered).toContain('<skill_content name="tdd">\n# Test-Driven');
  });

  test("should leave the resource block out when nothing sits beside the file", () => {
    expect(renderSkillContent(skill, [])).not.toContain("<skill_resources>");
  });

  test("should list the entries beside the skill", () => {
    const rendered = renderSkillContent(skill, ["references/", "run.py"]);

    expect(rendered).toContain(
      ["<skill_resources>", "references/", "run.py", "</skill_resources>"].join(
        "\n"
      )
    );
  });
});

describe(listSkillResources, () => {
  let dir = "";

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "skill-format-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("should list what sits beside the skill, directories first", async () => {
    const location = path.join(dir, "SKILL.md");
    await writeFile(location, "# Body\n");
    await writeFile(path.join(dir, "run.py"), "print(1)\n");
    await mkdir(path.join(dir, "references"));
    await writeFile(path.join(dir, "references", "deep.md"), "deep\n");

    await expect(listSkillResources(location)).resolves.toStrictEqual([
      "references/",
      "run.py",
    ]);
  });

  test("should never list the skill file itself", async () => {
    const location = path.join(dir, "SKILL.md");
    await writeFile(location, "# Body\n");

    await expect(listSkillResources(location)).resolves.toStrictEqual([]);
  });

  test("should cap a large directory and count the rest", async () => {
    const location = path.join(dir, "SKILL.md");
    await writeFile(location, "# Body\n");
    for (const name of ["a", "b", "c", "d", "e", "f", "g"]) {
      await writeFile(path.join(dir, `${name}.md`), name);
    }

    const listed = await listSkillResources(location);

    expect(listed).toHaveLength(7);
    expect(listed.slice(0, 6)).toStrictEqual([
      "a.md",
      "b.md",
      "c.md",
      "d.md",
      "e.md",
      "f.md",
    ]);
    expect(listed.at(-1)).toBe("(+1 more)");
  });

  test("should hide dot files", async () => {
    const location = path.join(dir, "SKILL.md");
    await writeFile(location, "# Body\n");
    await writeFile(path.join(dir, ".hidden"), "x");

    await expect(listSkillResources(location)).resolves.toStrictEqual([]);
  });
});

describe(skillFileFrom, () => {
  const location = "/skills/tdd/SKILL.md";

  test("should read the name and the body from the front matter", () => {
    const skill = skillFileFrom(
      "---\nname: tdd\ndescription: Red, green.\n---\n\n# Body\n",
      location
    );

    expect(skill).toStrictEqual({
      name: "tdd",
      location,
      body: "# Body",
    });
  });

  test("should name the skill after its directory when the front matter omits it", () => {
    expect(
      skillFileFrom("---\ndescription: No name.\n---\nBody\n", location)?.name
    ).toBe("tdd");
  });

  test("should return nothing when the front matter does not parse", () => {
    expect(
      skillFileFrom("---\ndescription: [unclosed\n---\nBody\n", location)
    ).toBeUndefined();
  });
});
