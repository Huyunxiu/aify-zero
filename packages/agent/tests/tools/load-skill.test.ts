import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { SkillManager } from "../../src/skill/skill-manager";
import type { SkillInfo } from "../../src/skill/skill-types";
import { createLoadSkillTool } from "../../src/tools/load-skill";

type ToolResult = { output: string; code: string };

type ToolOptions = { toolCallId: string; messages: readonly unknown[] };

const command = (skills: SkillManager) => {
  const tool = createLoadSkillTool({ skills });
  const { execute } = tool as unknown as {
    execute: (
      input: { skill: string },
      options: ToolOptions
    ) => Promise<ToolResult>;
  };

  return (skill: string, messages: readonly unknown[] = []) =>
    execute({ skill }, { toolCallId: "call-1", messages });
};

describe("load-skill", () => {
  let dir = "";

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "load-skill-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const skillAt = async (
    directoryName: string,
    body: string
  ): Promise<SkillInfo> => {
    const skillDir = path.join(dir, directoryName);
    await mkdir(skillDir, { recursive: true });
    const location = path.join(skillDir, "SKILL.md");
    await writeFile(
      location,
      ["---", `name: ${directoryName}`, "---", body].join("\n")
    );

    return {
      name: directoryName,
      description: "A skill.",
      location,
      dir: ".agents",
      content: body,
      category: "project",
      metadata: { name: directoryName },
      source: "filesystem",
    };
  };

  test("should name the skill directory the body resolves against", async () => {
    const skill = await skillAt("tdd", "# Body\n");
    const run = command(
      SkillManager.fromSkills([skill], { dirs: [".agents"] })
    );

    const result = await run("tdd");

    expect(result.code).toBe("ok");
    expect(result.output).toContain(
      `Skill directory: ${path.join(dir, "tdd")}`
    );
    expect(result.output).toContain("# Body");
  });

  test("should list what sits beside the skill", async () => {
    const skill = await skillAt("tdd", "# Body\n");
    await writeFile(path.join(dir, "tdd", "run.py"), "print(1)\n");
    const run = command(
      SkillManager.fromSkills([skill], { dirs: [".agents"] })
    );

    const result = await run("tdd");

    expect(result.output).toContain(
      "<skill_resources>\nrun.py\n</skill_resources>"
    );
  });

  test("should leave the resource block out for a skill that is one file", async () => {
    const skill = await skillAt("tdd", "# Body\n");
    const run = command(
      SkillManager.fromSkills([skill], { dirs: [".agents"] })
    );

    const result = await run("tdd");

    expect(result.output).not.toContain("<skill_resources>");
  });

  test("should point at a skill the conversation already holds", async () => {
    const skill = await skillAt("tdd", "# Body\n");
    const run = command(
      SkillManager.fromSkills([skill], { dirs: [".agents"] })
    );
    const first = await run("tdd");
    const messages = [
      { role: "user", content: "use tdd" },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "load-skill",
            output: { type: "text", value: first.output },
          },
        ],
      },
    ];

    const second = await run("tdd", messages);

    expect(second.code).toBe("ok");
    expect(second.output).toContain("already loaded");
    expect(second.output).not.toContain("# Body");
  });

  test("should load a skill again when the conversation lost its body", async () => {
    const skill = await skillAt("tdd", "# Body\n");
    const run = command(
      SkillManager.fromSkills([skill], { dirs: [".agents"] })
    );
    const first = await run("tdd");
    const pruned = `${first.output.slice(0, 40)}\n\n[... tool result middle pruned ...]\n\n`;
    const messages = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "load-skill",
            output: { type: "text", value: pruned },
          },
        ],
      },
    ];

    const second = await run("tdd", messages);

    expect(second.output).toContain("# Body");
  });

  test("should see a skill that arrived from storage as JSON", async () => {
    const skill = await skillAt("tdd", "# Body\n");
    const run = command(
      SkillManager.fromSkills([skill], { dirs: [".agents"] })
    );
    const first = await run("tdd");
    const messages = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "load-skill",
            output: {
              type: "json",
              value: { output: first.output, code: "ok" },
            },
          },
        ],
      },
    ];

    const second = await run("tdd", messages);

    expect(second.output).toContain("already loaded");
  });

  test("should point at a skill a checkpoint still carries", async () => {
    const skill = await skillAt("tdd", "# Body\n");
    const run = command(
      SkillManager.fromSkills([skill], { dirs: [".agents"] })
    );
    const messages = [
      {
        role: "user",
        content: [
          "<compacted-summary>",
          "Earlier work.",
          "</compacted-summary>",
          "",
          "<retained-skills>",
          '<skill_content name="tdd">',
          "# Body",
          "Skill directory: /tmp/tdd",
          "</skill_content>",
          "</retained-skills>",
        ].join("\n"),
      },
    ];

    const result = await run("tdd", messages);

    expect(result.output).toContain("already loaded");
  });

  test("should report an unknown name", async () => {
    const skill = await skillAt("tdd", "# Body\n");
    const run = command(
      SkillManager.fromSkills([skill], { dirs: [".agents"] })
    );

    const result = await run("absent");

    expect(result.code).toBe("error");
    expect(result.output).toContain("Skill not found: absent");
  });

  test("maintains 100% parity with disambiguated managed skills and rejects host-shadowed qualified names", async () => {
    const hostSkill = await skillAt("deploy", "# Host Deploy\n");
    const shadowedPluginSkill = {
      ...(await skillAt("deploy", "# Plugin Deploy\n")),
      origin: "plugin" as const,
      category: "global" as const,
      packageIdentity: {
        kind: "plugin" as const,
        canonicalId: "@acme/ops",
        pluginName: "ops",
      },
    };
    const pluginA = {
      ...(await skillAt("review", "# Alpha Review\n")),
      origin: "plugin" as const,
      category: "global" as const,
      packageIdentity: {
        kind: "plugin" as const,
        canonicalId: "@a/alpha",
        pluginName: "alpha",
      },
    };
    const pluginB = {
      ...(await skillAt("review", "# Beta Review\n")),
      location: path.join(dir, "other-plugin", "SKILL.md"),
      origin: "plugin" as const,
      category: "global" as const,
      packageIdentity: {
        kind: "plugin" as const,
        canonicalId: "@b/beta",
        pluginName: "beta",
      },
    };

    const manager = SkillManager.fromSkills(
      [hostSkill, shadowedPluginSkill, pluginA, pluginB],
      { dirs: [".agents"] }
    );
    const run = command(manager);

    // Shadowed plugin skill is neither listed nor callable by qualified backdoor.
    const backdoor = await run("ops:deploy");
    const hostLoaded = await run("deploy");
    const ambiguous = await run("review");
    const loadedA = await run("alpha:review");

    expect({
      backdoorCode: backdoor.code,
      hostCode: hostLoaded.code,
      hostHasBody: hostLoaded.output.includes("# Host Deploy"),
      ambiguousCode: ambiguous.code,
      loadedACode: loadedA.code,
      loadedAHasBody: loadedA.output.includes("# Alpha Review"),
    }).toStrictEqual({
      backdoorCode: "error",
      hostCode: "ok",
      hostHasBody: true,
      ambiguousCode: "error",
      loadedACode: "ok",
      loadedAHasBody: true,
    });
  });
});
