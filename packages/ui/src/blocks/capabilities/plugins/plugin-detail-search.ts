import type { CapabilityScope } from "@workspace/shared/plugin";

export type PluginDetailTab = "config" | "components" | "diagnostics";

export type PluginDetailSearch = {
  readonly tab?: PluginDetailTab;
  readonly scope?: CapabilityScope;
  readonly botId?: string;
  readonly projectId?: string;
};

export type RepoLocalPluginSearch = PluginDetailSearch & {
  readonly canonicalId: string;
};

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Parse the optional section and scope selection of one Plugin detail page. */
export function validatePluginDetailSearch(
  raw: Record<string, unknown>
): PluginDetailSearch {
  const tab =
    raw.tab === "config" ||
    raw.tab === "components" ||
    raw.tab === "diagnostics"
      ? raw.tab
      : undefined;
  const scope =
    raw.scope === "operator" || raw.scope === "bot" || raw.scope === "project"
      ? raw.scope
      : undefined;
  const botId = stringValue(raw.botId);
  const projectId = stringValue(raw.projectId);

  return {
    ...(tab === undefined ? {} : { tab }),
    ...(scope === undefined ? {} : { scope }),
    ...(botId === undefined ? {} : { botId }),
    ...(projectId === undefined ? {} : { projectId }),
  };
}

/** Parse the canonical id that identifies a repository-local Plugin. */
export function validateRepoLocalPluginSearch(
  raw: Record<string, unknown>
): RepoLocalPluginSearch {
  return {
    ...validatePluginDetailSearch(raw),
    canonicalId: stringValue(raw.canonicalId) ?? "",
  };
}
