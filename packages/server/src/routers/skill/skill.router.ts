import { existsSync } from "node:fs";
import path from "node:path";

import { getGlobalResourceRoots } from "@workspace/agent";
import {
  BuiltinSkillSource,
  SKILL_DIRS,
  SkillManager,
} from "@workspace/agent/skill";
import type { SkillDiagnostic, SkillMetadata } from "@workspace/agent/skill";
import z from "zod";

import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";

export type CapabilitySkillOrigin =
  | { readonly kind: "host"; readonly dir: string }
  | { readonly kind: "builtin" };

export interface CapabilitySkillItem {
  readonly name: string;
  readonly description: string;
  readonly content: string;
  readonly location: string;
  readonly dirPath: string;
  readonly origin: CapabilitySkillOrigin;
  readonly enabled: boolean;
  readonly toggleable: boolean;
  readonly overriddenBy?: { readonly kind: "host"; readonly dir: string };
  readonly diagnostics?: readonly SkillDiagnostic[];
  readonly metadata: SkillMetadata;
}

export interface GlobalSkillRootInfo {
  readonly dir: string;
  readonly path: string;
  readonly exists: boolean;
}

/** Create global skill listing and toggle procedures bound to one server runtime. */
export function createSkillRouter(runtime: ServerRuntime) {
  // GET /skills — list all skills (legacy endpoint)
  const list = publicProcedure
    .route({ method: "GET", path: "/skills" })
    .handler(async () => {
      const projectDir = await runtime.projectService.getPrimaryProjectDir();
      const skillManager = new SkillManager({ dirs: SKILL_DIRS });
      await skillManager.loadSkills({
        projectDir,
        ...(runtime.skillHomeDir === undefined
          ? {}
          : { homeDir: runtime.skillHomeDir }),
      });
      return {
        data: skillManager.listUserAvailableSkills(),
      };
    });

  // GET /skills/global — list host global skills and Built-in Skills with origin and enable state
  const listGlobal = publicProcedure
    .route({ method: "GET", path: "/skills/global" })
    .handler(
      async (): Promise<{
        skills: CapabilitySkillItem[];
        roots: GlobalSkillRootInfo[];
        diagnostics: SkillDiagnostic[];
        disabledGlobalSkills: string[];
      }> => {
        const manager = new SkillManager({ dirs: SKILL_DIRS });
        const [builtinSkills, settings] = await Promise.all([
          new BuiltinSkillSource().load({ projectDir: "" }),
          runtime.settingsService.getUserSettings(),
          manager.loadSkills({
            scanProject: false,
            globalMode: "all",
            ...(runtime.skillHomeDir === undefined
              ? {}
              : { homeDir: runtime.skillHomeDir }),
          }),
        ]);

        const disabledSet = new Set(settings.disabledGlobalSkills);
        const hostWinners = manager.listUserAvailableSkills();
        const enabledHostByName = new Map(
          hostWinners
            .filter((skill) => !disabledSet.has(skill.name))
            .map((skill) => [skill.name, skill] as const)
        );

        const hostItems: CapabilitySkillItem[] = hostWinners.map((skill) => ({
          name: skill.name,
          description: skill.description,
          content: skill.content,
          location: skill.location,
          dirPath: path.dirname(skill.location),
          origin: { kind: "host", dir: skill.dir },
          enabled: !disabledSet.has(skill.name),
          toggleable: true,
          ...(skill.diagnostics === undefined
            ? {}
            : { diagnostics: skill.diagnostics }),
          metadata: skill.metadata,
        }));

        const builtinItems: CapabilitySkillItem[] = builtinSkills.map(
          (skill) => {
            const override = enabledHostByName.get(skill.name);
            return {
              name: skill.name,
              description: skill.description,
              content: skill.content,
              location: skill.location,
              dirPath: path.dirname(skill.location),
              origin: { kind: "builtin" },
              enabled: true,
              toggleable: false,
              ...(override === undefined
                ? {}
                : {
                    overriddenBy: { kind: "host", dir: override.dir },
                  }),
              ...(skill.diagnostics === undefined
                ? {}
                : { diagnostics: skill.diagnostics }),
              metadata: skill.metadata,
            };
          }
        );

        const roots: GlobalSkillRootInfo[] = getGlobalResourceRoots(
          SKILL_DIRS,
          runtime.skillHomeDir
        ).map(({ dir, root }) => {
          const skillsPath = path.join(root, "skills");
          return { dir, path: skillsPath, exists: existsSync(skillsPath) };
        });

        return {
          skills: [...hostItems, ...builtinItems],
          roots,
          diagnostics: manager.scanDiagnostics,
          disabledGlobalSkills: settings.disabledGlobalSkills,
        };
      }
    );

  // POST /skills/global/toggle — atomically enable or disable one host global skill
  const setGlobalEnabled = publicProcedure
    .route({ method: "POST", path: "/skills/global/toggle" })
    .input(
      z.object({
        name: z.string().min(1),
        enabled: z.boolean(),
      })
    )
    .handler(async ({ input }) => {
      const settings = await runtime.settingsService.getUserSettings();
      const next = new Set(settings.disabledGlobalSkills);
      if (input.enabled) {
        next.delete(input.name);
      } else {
        next.add(input.name);
      }
      const updated = await runtime.settingsService.updateUserSettings({
        disabledGlobalSkills: [...next].toSorted(),
      });
      return {
        name: input.name,
        enabled: input.enabled,
        disabledGlobalSkills: updated.disabledGlobalSkills,
      };
    });

  return {
    list,
    listGlobal,
    setGlobalEnabled,
  };
}
