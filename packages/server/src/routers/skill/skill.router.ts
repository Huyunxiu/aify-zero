import { SKILL_DIRS, SkillManager } from "@workspace/agent/skill";

import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";

/** Create global skill listing procedures bound to one server runtime. */
export function createSkillRouter(runtime: ServerRuntime) {
  // GET /skills — list all skills
  const list = publicProcedure
    .route({ method: "GET", path: "/skills" })
    .handler(async () => {
      const projectDir = await runtime.projectService.getPrimaryProjectDir();
      const skillManager = new SkillManager({ dirs: SKILL_DIRS });
      await skillManager.loadSkills(projectDir);
      return {
        data: skillManager.listUserAvailableSkills(),
      };
    });

  return {
    list,
  };
}
