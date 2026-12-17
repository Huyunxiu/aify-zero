import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ARTIFACT_UI_SDK_WEB_VERSION,
  artifactUiSdkWebUrls,
} from "@workspace/agent-client";
import { afterEach, describe, expect, test } from "vitest";

import {
  ARTIFACT_HTML_SKILL_NAME,
  BuiltinSkillSource,
  FileSystemSkillSource,
  loadSkillManager,
} from "../../src/resources";
import { createLoadSkillTool } from "../../src/tools/load-skill";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe("built-in skills", () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test("provides artifact-html referencing version-pinned local @ui-sdk/web assets", async () => {
    const projectDir = createTempDir("builtin-skill-proj-");
    const manager = await loadSkillManager(
      [
        new FileSystemSkillSource({ globalMode: "none", scanProject: false }),
        new BuiltinSkillSource(),
      ],
      { projectDir }
    );
    const urls = artifactUiSdkWebUrls(ARTIFACT_UI_SDK_WEB_VERSION);

    expect(manager.promptBlock()).toContain(ARTIFACT_HTML_SKILL_NAME);
    const skill = manager.getByName(ARTIFACT_HTML_SKILL_NAME);
    expect({
      defined: skill !== undefined,
      category: skill?.category,
      source: skill?.source,
      hasScriptUrl: skill?.content.includes(urls.scriptUrl),
      hasStyleUrl: skill?.content.includes(urls.styleUrl),
    }).toStrictEqual({
      defined: true,
      category: "builtin",
      source: "builtin",
      hasScriptUrl: true,
      hasStyleUrl: true,
    });
  });

  test("allows project, bot, and global skills to override a built-in skill of the same name", async () => {
    const projectDir = createTempDir("builtin-override-proj-");
    const overrideDir = join(
      projectDir,
      ".agents",
      "skills",
      ARTIFACT_HTML_SKILL_NAME
    );
    mkdirSync(overrideDir, { recursive: true });
    writeFileSync(
      join(overrideDir, "SKILL.md"),
      `---\nname: ${ARTIFACT_HTML_SKILL_NAME}\ndescription: Custom project override.\n---\nUse custom override.`,
      "utf-8"
    );

    const manager = await loadSkillManager(
      [
        new FileSystemSkillSource({ globalMode: "none", scanProject: true }),
        new BuiltinSkillSource(),
      ],
      { projectDir }
    );
    const winner = manager.getByName(ARTIFACT_HTML_SKILL_NAME);

    expect(winner?.category).toBe("project");
    expect(winner?.content).toContain("Use custom override.");
  });

  test("load-skill renders built-in skills without a disk directory line", async () => {
    const projectDir = createTempDir("builtin-load-proj-");
    const manager = await loadSkillManager([new BuiltinSkillSource()], {
      projectDir,
    });
    const tool = createLoadSkillTool({ skills: manager });

    const result = (await tool.execute({ skill: ARTIFACT_HTML_SKILL_NAME }, {
      toolCallId: "tc-skill",
      messages: [],
    } as never)) as { code: string; output: string };

    expect(result.code).toBe("ok");
    expect(result.output).toContain(
      `<skill_content name="${ARTIFACT_HTML_SKILL_NAME}">`
    );
    expect(result.output).not.toContain("Skill directory:");
    expect(result.output).not.toContain("Relative paths in this skill");
  });
});
