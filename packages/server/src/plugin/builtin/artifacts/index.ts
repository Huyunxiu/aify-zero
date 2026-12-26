import type { BuiltInPluginRegistry } from "../../builtin-plugins";
import { loadPluginDirectory } from "../../manifest-loader";
import {
  ARTIFACTS_ASSETS_ROOT,
  ARTIFACTS_PLUGIN_ROOT,
} from "./format-registry";
import {
  ARTIFACTS_AUTO_APPROVE_TOOLS,
  ARTIFACTS_CANONICAL_ID,
  createArtifactsMcpTransport,
} from "./mcp-server";
import { ArtifactsPluginStore } from "./store";

/** Register the official swappable `@aify/artifacts` Built-in Plugin (`Origin: builtin`). */
export function registerArtifactsBuiltInPlugin(
  registry: BuiltInPluginRegistry,
  dataDir: string
): ArtifactsPluginStore {
  const loaded = loadPluginDirectory(ARTIFACTS_PLUGIN_ROOT, {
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
    rootPath: ARTIFACTS_PLUGIN_ROOT,
    assetsRoot: ARTIFACTS_ASSETS_ROOT,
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
