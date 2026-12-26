import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { BuiltinSkillSource, loadSkillManager } from "../../src/resources";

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

  test("no longer ships legacy kernel artifact-html skill", async () => {
    const projectDir = createTempDir("builtin-skill-proj-");
    const manager = await loadSkillManager([new BuiltinSkillSource()], {
      projectDir,
    });
    expect(manager.getByName("artifact-html")).toBeUndefined();
    expect(manager.skills).toStrictEqual([]);
  });
});
