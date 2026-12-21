import type { ResourceLoadContext, SkillSource } from "../../resources/types";
import type { SkillInfo } from "../skill-types";
import { createArtifactHtmlSkill } from "./artifact-html";

/** Skill source providing built-in application skills such as `artifact-html`. */
export class BuiltinSkillSource implements SkillSource {
  load(_context: ResourceLoadContext): Promise<SkillInfo[]> {
    return Promise.resolve([createArtifactHtmlSkill()]);
  }
}

export {
  ARTIFACT_HTML_SKILL_DESCRIPTION,
  ARTIFACT_HTML_SKILL_NAME,
  createArtifactHtmlSkill,
} from "./artifact-html";
