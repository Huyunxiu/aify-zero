import {
  pluginMcpServerId,
  pluginMcpServerIdPrefix,
} from "@workspace/shared/plugin";

const PLUGIN_MCP_ID_PREFIX = "plugin:";

export { pluginMcpServerId, pluginMcpServerIdPrefix };

/** Parse a `plugin:<installId>:<serverKey>` runtime id, or return null for non-plugin servers. */
export function parsePluginMcpServerId(
  serverId: string
): { readonly installId: string; readonly serverKey: string } | null {
  if (!serverId.startsWith(PLUGIN_MCP_ID_PREFIX)) {
    return null;
  }
  const rest = serverId.slice(PLUGIN_MCP_ID_PREFIX.length);
  const sep = rest.indexOf(":");
  if (sep <= 0 || sep === rest.length - 1) {
    return null;
  }
  return {
    installId: rest.slice(0, sep),
    serverKey: rest.slice(sep + 1),
  };
}
