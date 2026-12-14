import { existsSync } from "node:fs";
import path from "node:path";

import { getGlobalResourceRoots } from "../resource-dirs";
import { SKILL_DIRS } from "./skill-manager";

/**
 * The directories a session may read but never write.
 *
 * A container backend shows the model only its mounts, and a skill's scripts
 * live beside its SKILL.md. Without these mounts the scan can read the body and
 * the model cannot run a single line of the skill.
 *
 * This is a sandbox decision, so it lives apart from the scan that ranks skills.
 */
export function skillReadOnlyDirs(botSkillsDir: string): string[] {
  const host = getGlobalResourceRoots(SKILL_DIRS).map((root) =>
    path.join(root.root, "skills")
  );

  return [botSkillsDir, ...host].filter((dir) => existsSync(dir));
}
