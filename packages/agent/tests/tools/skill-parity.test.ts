import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import type { AgentContext } from "../../src/agent-context";
import { SkillManager } from "../../src/skill/skill-manager";
import { createLoadSkillTool } from "../../src/tools/load-skill";
import { createReadFileTool } from "../../src/tools/read-file";
import { testSandbox } from "../helpers/sandbox.js";

type ToolResult = { output: string; code: string };

const run = async (
  tool: unknown,
  input: Record<string, unknown>
): Promise<ToolResult> => {
  const { execute } = tool as {
    execute: (input: unknown, options: unknown) => Promise<ToolResult>;
  };

  return await execute(input, { toolCallId: "call-1", messages: [] });
};

describe("one skill, two tools", () => {
  let projectDir = "";

  beforeEach(async () => {
    projectDir = await realpath(
      await mkdtemp(path.join(tmpdir(), "skill-parity-"))
    );
  });

  afterEach(async () => {
    await rm(projectDir, { recursive: true, force: true });
  });

  test("should give the same block for the same file", async () => {
    const skillDir = path.join(projectDir, ".agents", "skills", "tdd");
    const location = path.join(skillDir, "SKILL.md");
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      location,
      [
        "---",
        "name: tdd",
        "description: Red, green.",
        "---",
        "",
        "# Body",
        "",
        "Last line.",
        "",
        "",
      ].join("\n")
    );
    await writeFile(path.join(skillDir, "run.py"), "print(1)\n");

    const manager = new SkillManager({ dirs: [".agents"] });
    await manager.loadSkills({ projectDir, globalMode: "none" });

    const agentContext = {
      sessionId: "session-1",
      projectDirs: [projectDir],
      primaryProjectDir: projectDir,
      sessionDir: projectDir,
      sandbox: testSandbox(projectDir),
    } as unknown as AgentContext;

    const loaded = await run(createLoadSkillTool({ skills: manager }), {
      skill: "tdd",
    });
    const read = await run(createReadFileTool({ agentContext }), {
      path: location,
    });

    expect(loaded.code).toBe("ok");
    expect(read.code).toBe("ok");
    expect(read.output).toBe(loaded.output);
  });
});
