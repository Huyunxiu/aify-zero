const PLUGIN_MCP_ID_PREFIX = "plugin:";

/** Stable runtime id of one MCP Server owned by a Plugin Install Record. */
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
