import { existsSync } from "node:fs";
import path from "node:path";

/** Environment variable pointing to staged Built-in Plugin directories in packaged hosts. */
export const BUILTIN_PLUGINS_DIR_ENV = "AIFY_BUILTIN_PLUGINS_DIR";

const PACKAGE_ROOT = path.resolve(import.meta.dirname, "..");
const PACKAGED_SERVER_ROOT = path.join(
  import.meta.dirname,
  "builtin-plugins",
  "deepseek-tools"
);

function resolveElectronResourcesRoot(): string | undefined {
  const { resourcesPath } = process as NodeJS.Process & {
    readonly resourcesPath?: string;
  };
  if (typeof resourcesPath !== "string" || resourcesPath.trim() === "") {
    return undefined;
  }
  return path.join(
    resourcesPath,
    "resources",
    "builtin-plugins",
    "deepseek-tools"
  );
}

/**
 * Resolve the `@aify/deepseek-tools` plugin directory (`aify-plugin.json` and
 * `skills/`) across development, standalone server, and packaged desktop runs.
 */
export function resolveDeepSeekToolsPluginRoot(
  env: NodeJS.ProcessEnv = process.env
): string {
  const candidates: string[] = [];
  const envDir = env[BUILTIN_PLUGINS_DIR_ENV]?.trim();
  if (envDir) {
    candidates.push(path.join(envDir, "deepseek-tools"));
  }
  const electronResourcesRoot = resolveElectronResourcesRoot();
  if (electronResourcesRoot !== undefined) {
    candidates.push(electronResourcesRoot);
  }
  candidates.push(PACKAGED_SERVER_ROOT, PACKAGE_ROOT);

  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, "aify-plugin.json"))) {
      return candidate;
    }
  }
  return PACKAGE_ROOT;
}
