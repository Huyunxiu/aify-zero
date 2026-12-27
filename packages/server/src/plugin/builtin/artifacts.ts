import {
  ARTIFACTS_AUTO_APPROVE_TOOLS,
  ARTIFACTS_CANONICAL_ID,
  ArtifactsPluginStore,
  createArtifactsMcpTransport,
  resolveArtifactsAssetPath,
  resolveArtifactsPaths,
} from "@aify/artifacts";

import type { BuiltInPluginRegistry } from "../builtin-plugins";
import { loadPluginDirectory } from "../manifest-loader";

/** Register the official swappable `@aify/artifacts` Built-in Plugin (`Origin: builtin`). */
export function registerArtifactsBuiltInPlugin(
  registry: BuiltInPluginRegistry,
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env
): ArtifactsPluginStore {
  const { pluginRoot, assetsRoot } = resolveArtifactsPaths(env);
  const loaded = loadPluginDirectory(pluginRoot, {
    pluginDataDir: dataDir,
  });
  if (!loaded.ok) {
    throw new Error(
      `Failed to load @aify/artifacts Built-in Plugin: ${loaded.message}`
    );
  }
  const store = new ArtifactsPluginStore(dataDir);

  registry.register({
    canonicalId: ARTIFACTS_CANONICAL_ID,
    manifest: loaded.manifest,
    rootPath: pluginRoot,
    assetsRoot,
    resolveAssetPath: (relPath) =>
      resolveArtifactsAssetPath(relPath, { assetsRoot }),
    dataDir,
    skills: loaded.skills,
    defaultEnabled: true,
    inProcessServers: {
      main: {
        description:
          "Interactive React and HTML Artifacts with immutable revisions and opt-in storage.",
        exposure: "direct",
        autoApproveTools: ARTIFACTS_AUTO_APPROVE_TOOLS,
        createTransport: (context) =>
          createArtifactsMcpTransport({
            context,
            store,
          }),
      },
    },
  });

  return store;
}
