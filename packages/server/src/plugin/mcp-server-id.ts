const PLUGIN_MCP_ID_PREFIX = "plugin:";

/** Stable runtime id of one MCP Server owned by an Install Record. */
export function pluginMcpServerId(
  installId: string,
  serverKey: string
): string {
  return `${PLUGIN_MCP_ID_PREFIX}${installId}:${serverKey}`;
}

/** Prefix shared by every MCP Server runtime id owned by one Install Record. */
export function pluginMcpServerIdPrefix(installId: string): string {
  return `${PLUGIN_MCP_ID_PREFIX}${installId}:`;
}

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
