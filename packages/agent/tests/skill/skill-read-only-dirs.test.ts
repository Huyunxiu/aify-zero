import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { skillReadOnlyDirs } from "../../src/skill/read-only-dirs.js";

describe(skillReadOnlyDirs, () => {
  let dir = "";

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "skill-read-only-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("should keep the Bot skills directory first", () => {
    const dirs = skillReadOnlyDirs(dir);

    expect(dirs[0]).toBe(dir);
  });

  test("should drop a directory that does not exist", () => {
    const absent = path.join(dir, "absent");

    expect(skillReadOnlyDirs(absent)).not.toContain(absent);
  });
});
