import * as React from "react";

import {
  backgroundActivityCounts,
  emptyBackgroundActivities,
  groupBackgroundActivitiesByKind,
} from "../../lib/session/background-activity";
/**
 * The background activity value of one conversation.
 *
 * The conversation client holds the snapshot and the operations. This hook
 * binds the slices the surfaces read and gives them the page-level commands:
 * open the Activity View, and name a subagent. Each surface reads the value
 * through the context, so the body never reports its activity up to a page.
 */
import type {
  SessionClient,
  SubagentApprovalRequest,
} from "../../lib/session/session-client";
import { queryClient } from "../../lib/transport/orpc";
import { invalidateAllowRuleTargets } from "../approval/allow-rule-targets";
import type { BackgroundActivityValue } from "./context";
import { useBackgroundActivityControls } from "./use-activity-actions";

export type SessionActivityOptions = {
  readonly botId: string;
  readonly client: SessionClient;
  /** Show the panel on the background activity view. */
  readonly openPanel: () => void;
  /** Name one subagent, so its record view opens. */
  readonly selectSubagent: (subagentSessionId: string) => void;
  readonly sessionId: string | undefined;
};

export function useSessionActivityValue({
  botId,
  client,
  openPanel,
  selectSubagent,
  sessionId,
}: SessionActivityOptions): BackgroundActivityValue {
  const activities = React.useSyncExternalStore(
    client.subscribe,
    client.getActivities,
    client.getActivities
  );
  const hasLoadedActivities = React.useSyncExternalStore(
    client.subscribe,
    client.hasLoadedActivities,
    client.hasLoadedActivities
  );
  const runProgress = React.useSyncExternalStore(
    client.subscribe,
    client.getRunProgress,
    client.getRunProgress
  );
  const { openJobOutput } = client;

  const handleRespondSubagentApproval = React.useCallback(
    async (input: SubagentApprovalRequest) => {
      const outcome = await client.respondSubagentApproval(input);
      invalidateAllowRuleTargets({
        botId,
        queryClient,
        scope: input.allowRuleScope,
        sessionId,
      });

      return outcome;
    },
    [botId, client, sessionId]
  );

  const controls = useBackgroundActivityControls({
    cancelTimer: client.cancelTimer,
    killJob: client.killJob,
    respondSubagentApproval: handleRespondSubagentApproval,
    stopSubagent: client.stopSubagent,
  });
  const snapshot = React.useMemo(
    () => activities ?? emptyBackgroundActivities(),
    [activities]
  );
  const refresh = React.useCallback(() => {
    void client.refreshActivities();
  }, [client]);

  return React.useMemo<BackgroundActivityValue>(
    () => ({
      activities,
      controls,
      counts: backgroundActivityCounts(snapshot),
      groups: groupBackgroundActivitiesByKind(snapshot),
      loaded: hasLoadedActivities,
      openJobOutput,
      openPanel,
      refresh,
      ...(runProgress === undefined ? {} : { runProgress }),
      selectSubagent,
    }),
    [
      activities,
      controls,
      hasLoadedActivities,
      openJobOutput,
      openPanel,
      refresh,
      runProgress,
      selectSubagent,
      snapshot,
    ]
  );
}
