import { existsSync } from "node:fs";
import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";

import { WORKSPACE_ROOT } from "../packages/db/src/paths";
import { buildArtifactRuntimeAssets } from "../plugins/artifacts/scripts/build-runtime";

/**
 * Stages bundled first-party Built-in Plugin packages into `directory`.
 *
 * Built-in Plugins ship non-JS assets (`aify-plugin.json`, `ui/`, `skills/`,
 * and generated offline `runtime/` bundles) that Vite cannot inline into a JS
 * bundle or serve from inside an `asar` archive:
 *
 *   - `apps/server`: `dist/builtin-plugins/artifacts`, next to `dist/index.js`;
 *   - `apps/desktop`: `resources/builtin-plugins/artifacts`, carried by `extraResource`.
 */
export async function stageBuiltInPlugins(directory: string): Promise<string> {
  const artifactsSource = path.join(WORKSPACE_ROOT, "plugins", "artifacts");
  const manifestPath = path.join(artifactsSource, "aify-plugin.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing @aify/artifacts manifest at ${manifestPath}`);
  }

  const { outputRoot: runtimeSource } = await buildArtifactRuntimeAssets({
    quiet: true,
  });

  const artifactsTarget = path.join(directory, "artifacts");
  await rm(artifactsTarget, { recursive: true, force: true });
  await mkdir(artifactsTarget, { recursive: true });

  await cp(manifestPath, path.join(artifactsTarget, "aify-plugin.json"));
  await cp(path.join(artifactsSource, "ui"), path.join(artifactsTarget, "ui"), {
    recursive: true,
    preserveTimestamps: true,
  });
  await cp(
    path.join(artifactsSource, "skills"),
    path.join(artifactsTarget, "skills"),
    { recursive: true, preserveTimestamps: true }
  );
  await cp(runtimeSource, path.join(artifactsTarget, "runtime"), {
    recursive: true,
    preserveTimestamps: true,
  });

  return artifactsTarget;
}
