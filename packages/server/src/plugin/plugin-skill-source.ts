import type { SkillSource } from "@workspace/agent";
import type { SkillCategory, SkillInfo } from "@workspace/agent/skill";

import type { LoadedPluginSkill } from "./manifest-loader";

export interface PluginSkillEntry {
  readonly installId: string;
  readonly canonicalId: string;
  readonly pluginName: string;
  readonly origin: "plugin" | "registry";
  readonly category: Exclude<SkillCategory, "builtin">;
  readonly skill: LoadedPluginSkill;
}

/**
 * SkillSource that exposes active Plugin and standalone Registry Item Skills
 * to `SkillExtension` at each new Run's Assembly Generation.
 *
 * Supplies explicit `origin`, `category` (activating Capability Scope), and
 * `packageIdentity` so `SkillManager` enforces `host` shadowing and cross-package
 * auto-disambiguation cleanly without relying on synthetic priority hacks.
 */
export class PluginSkillSource implements SkillSource {
  readonly #getEntries: () => readonly PluginSkillEntry[];

  constructor(getEntries: () => readonly PluginSkillEntry[]) {
    this.#getEntries = getEntries;
  }

  load(): Promise<SkillInfo[]> {
    return Promise.resolve(
      this.#getEntries().map(
        ({ installId, canonicalId, pluginName, origin, category, skill }) => ({
          name: skill.name,
          description: skill.description,
          location: skill.location,
          dir: `${origin}:${canonicalId}`,
          content: skill.content,
          category,
          metadata: skill.metadata,
          source: "filesystem",
          origin,
          packageIdentity: {
            kind: origin,
            canonicalId,
            pluginName,
            installId,
          },
          ...(skill.diagnostics === undefined
            ? {}
            : { diagnostics: skill.diagnostics }),
        })
      )
    );
  }
}
