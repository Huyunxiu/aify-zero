import type { Sandbox } from "@workspace/sandbox";

import type { ContextFile } from "../context-files";
import type { SkillInfo } from "../skill/skill-types";

/**
 * Context available when loading Skills and context files.
 *
 * `projectDir` and `sandbox` serve project-level resources (`AGENTS.md` and
 * `.agents/skills/`) through the session Sandbox instead of host disk.
 */
export type ResourceLoadContext = {
  projectDir: string;
  sandbox?: Sandbox;
  userId?: string;
  projectId?: string;
};

export interface SkillSource {
  load(context: ResourceLoadContext): Promise<SkillInfo[]>;
}

export interface ContextSource {
  load(context: ResourceLoadContext): Promise<ContextFile[]>;
}
