import { existsSync } from "node:fs";
import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";

import { WORKSPACE_ROOT } from "../packages/db/src/paths";
import { buildArtifactRuntimeAssets } from "../plugins/artifacts/scripts/build-runtime";

/**
 * Stages bundled first-party Built-in Plugin packages into `directory`.
 *
 * Built-in Plugins ship non-JS assets (`aify-plugin.json`, optional `ui/`,
 * `skills/`, and generated offline `runtime/` bundles) that Vite cannot inline
 * into a JS bundle or serve from inside an `asar` archive:
 *
 *   - `apps/server`: `dist/builtin-plugins/<plugin>`, next to `dist/index.js`;
 *   - `apps/desktop`: `resources/builtin-plugins/<plugin>`, carried by `extraResource`.
 */
export async function stageBuiltInPlugins(directory: string): Promise<void> {
  const plugins = [
    {
      dirName: "artifacts",
      canonicalId: "@aify/artifacts",
      hasUi: true,
      hasRuntime: true,
    },
    {
      dirName: "deepseek-tools",
      canonicalId: "@aify/deepseek-tools",
      hasUi: false,
      hasRuntime: false,
    },
  ] as const;

  for (const plugin of plugins) {
    const sourceRoot = path.join(WORKSPACE_ROOT, "plugins", plugin.dirName);
    const manifestPath = path.join(sourceRoot, "aify-plugin.json");
    if (!existsSync(manifestPath)) {
      throw new Error(
        `Missing ${plugin.canonicalId} manifest at ${manifestPath}`
      );
    }

    const targetDir = path.join(directory, plugin.dirName);
    await rm(targetDir, { recursive: true, force: true });
    await mkdir(targetDir, { recursive: true });

    await cp(manifestPath, path.join(targetDir, "aify-plugin.json"));
    const skillsSource = path.join(sourceRoot, "skills");
    if (existsSync(skillsSource)) {
      await cp(skillsSource, path.join(targetDir, "skills"), {
        recursive: true,
        preserveTimestamps: true,
      });
    }
    if (plugin.hasUi) {
      await cp(path.join(sourceRoot, "ui"), path.join(targetDir, "ui"), {
        recursive: true,
        preserveTimestamps: true,
      });
    }
    if (plugin.hasRuntime) {
      const { outputRoot: runtimeSource } = await buildArtifactRuntimeAssets({
        quiet: true,
      });
      await cp(runtimeSource, path.join(targetDir, "runtime"), {
        recursive: true,
        preserveTimestamps: true,
      });
    }
  }
}
