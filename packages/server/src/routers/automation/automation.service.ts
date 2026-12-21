import type { SessionHost } from "../../session/host";
import type { AutomationStore } from "../../storage/automation-store";

/**
 * Delete one Automation and its run sessions through one lifecycle.
 *
 * The run sessions go first through the Delete Session authority, so their
 * subtrees, background work, Sandboxes, and memory lifecycle stay in one place.
 * A busy run refuses the whole call before any row is removed. The Automation
 * row then goes only after the sessions that belong to it are gone.
 */
export function createAutomationService(deps: {
  store: Pick<AutomationStore, "get" | "sessions" | "deleteRow">;
  sessionHost: Pick<SessionHost, "deleteSessions">;
}) {
  const deleteAutomation = async (
    automationId: string
  ): Promise<{ deleted: boolean; deletedSessionIds: string[] }> => {
    const automation = await deps.store.get(automationId);

    if (automation === null) {
      return { deleted: false, deletedSessionIds: [] };
    }

    const runs = await deps.store.sessions(automationId);
    const removed = await deps.sessionHost.deleteSessions(
      runs.map((run) => run.id)
    );
    const deleted = await deps.store.deleteRow(automationId);

    return { deleted, deletedSessionIds: removed.sessionIds };
  };

  return { deleteAutomation };
}

export type AutomationService = ReturnType<typeof createAutomationService>;
