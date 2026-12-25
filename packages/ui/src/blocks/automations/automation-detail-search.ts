export type AutomationDetailTab = "overview" | "runs";

export type AutomationDetailSearch = {
  readonly run?: string;
  readonly tab?: AutomationDetailTab;
};

/** The selected Automation detail tab; an absent tab opens Overview. */
export const automationDetailTab = (
  search: AutomationDetailSearch
): AutomationDetailTab => search.tab ?? "overview";

/**
 * Read the two Automation-detail parameters from an untrusted search object.
 *
 * A wrong tab name falls back to the default; an empty run id is absent. The
 * old `settings` tab is an alias of the editable Overview, so old links stay
 * useful.
 */
export const validateAutomationDetailSearch = (
  search: Record<string, unknown>
): AutomationDetailSearch => ({
  ...(typeof search.run === "string" && search.run !== ""
    ? { run: search.run }
    : {}),
  ...(search.tab === "overview" || search.tab === "settings"
    ? { tab: "overview" as const }
    : search.tab === "runs"
      ? { tab: "runs" as const }
      : {}),
});
