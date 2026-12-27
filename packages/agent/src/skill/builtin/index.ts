import type { ResourceLoadContext, SkillSource } from "../../resources/types";
import type { SkillInfo } from "../skill-types";

/**
 * Kernel built-in skill source.
 *
 * Interactive Artifact authoring guidance moved out of the kernel into the
 * swappable `@aify/artifacts` Built-in Plugin (`skills/artifacts/SKILL.md`).
 */
export class BuiltinSkillSource implements SkillSource {
  load(_context: ResourceLoadContext): Promise<SkillInfo[]> {
    return Promise.resolve([]);
  }
}
