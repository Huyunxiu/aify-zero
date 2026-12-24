import type { QueryClient } from "@tanstack/react-query";

import { AUTOMATION_QUERY_KEYS } from "../../lib/automation-queries";

/**
 * What `Run now` says, keyed by the answer it brings back.
 *
 * Three answers, one line each: a run that started, an Automation with no Model to
 * run on, and a run that is still going.
 */
export const AUTOMATION_RUN_NOW_NOTICES = {
  started: { description: "automations.runStarted", type: "success" },
  "no-model": { description: "automations.runNoModel", type: "error" },
  "previous-run-active": {
    description: "automations.runSkipped",
    type: "info",
  },
} as const;

/**
 * Invalidate every read a write to an Automation can change.
 *
 * The list, the folder counts, and the badge always move together. When the
 * caller names one Automation, its run list moves with them.
 */
export const invalidateAutomationReads = async (
  queryClient: QueryClient,
  automationId?: string
): Promise<void> => {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: AUTOMATION_QUERY_KEYS.list }),
    queryClient.invalidateQueries({ queryKey: AUTOMATION_QUERY_KEYS.folders }),
    queryClient.invalidateQueries({ queryKey: AUTOMATION_QUERY_KEYS.badge }),
    ...(automationId === undefined
      ? []
      : [
          queryClient.invalidateQueries({
            queryKey: AUTOMATION_QUERY_KEYS.sessions(automationId),
          }),
        ]),
  ]);
};
