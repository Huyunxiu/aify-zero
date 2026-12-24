import type { SkillSource } from "@workspace/agent";
import type { SkillInfo } from "@workspace/agent/skill";

import type { LoadedPluginSkill } from "./manifest-loader";

export interface PluginSkillEntry {
  readonly installId: string;
  readonly canonicalId: string;
  readonly skill: LoadedPluginSkill;
}

/**
 * SkillSource that exposes active Plugin and standalone Registry Item Skills
 * to `SkillExtension` at each new Run's Assembly Generation.
 *
 * Emits at `category: "global"` with `priority: 10` so host skills
 * (`project > bot > global` at priority 0) override managed skills, while
 * managed skills override Built-in Skills (`category: "builtin"`).
 */
export class PluginSkillSource implements SkillSource {
  readonly #getEntries: () => readonly PluginSkillEntry[];

  constructor(getEntries: () => readonly PluginSkillEntry[]) {
    this.#getEntries = getEntries;
  }

  load(): Promise<SkillInfo[]> {
    return Promise.resolve(
      this.#getEntries().map(({ canonicalId, skill }) => ({
        name: skill.name,
        description: skill.description,
        location: skill.location,
        dir: `plugin:${canonicalId}`,
        content: skill.content,
        category: "global",
        metadata: skill.metadata,
        source: "filesystem",
        priority: 10,
        ...(skill.diagnostics === undefined
          ? {}
          : { diagnostics: skill.diagnostics }),
      }))
    );
  }
}
