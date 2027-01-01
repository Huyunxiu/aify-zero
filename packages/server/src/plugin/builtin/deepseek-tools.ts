import {
  createDeepSeekToolsTransport,
  DEEPSEEK_TOOLS_CANONICAL_ID,
  resolveDeepSeekToolsPluginRoot,
} from "@aify/deepseek-tools";

import type { BuiltInPluginRegistry } from "../builtin-plugins";
import { loadPluginDirectory } from "../manifest-loader";

/** Register the official swappable `@aify/deepseek-tools` Built-in Plugin (`Origin: builtin`). */
export function registerDeepSeekToolsBuiltInPlugin(
  registry: BuiltInPluginRegistry,
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env
): void {
  const pluginRoot = resolveDeepSeekToolsPluginRoot(env);
  const loaded = loadPluginDirectory(pluginRoot, {
    pluginDataDir: dataDir,
  });
  if (!loaded.ok) {
    throw new Error(
      `Failed to load @aify/deepseek-tools Built-in Plugin: ${loaded.message}`
    );
  }

  registry.register({
    canonicalId: DEEPSEEK_TOOLS_CANONICAL_ID,
    manifest: loaded.manifest,
    rootPath: pluginRoot,
    dataDir,
    skills: loaded.skills,
    // Requires a third-party DeepSeek API key, so start disabled until the Operator opts in.
    defaultEnabled: false,
    inProcessServers: {
      main: {
        description:
          "Official DeepSeek standalone Tool APIs: web search, image search, and server-side web fetch.",
        exposure: "direct",
        createTransport: (context) => createDeepSeekToolsTransport({ context }),
      },
    },
  });
}
