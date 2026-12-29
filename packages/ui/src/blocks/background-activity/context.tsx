/**
 * The background activity of one session, shared by the dock and the panel.
 *
 * Both surfaces read one snapshot and one set of controls from here. The
 * provider sits in the session, so a surface added later reads the same value
 * without a new prop chain.
 */
import type {
  RunProgressSnapshot,
  SessionBackgroundActivities,
} from "@workspace/agent-client";
import * as React from "react";

import type {
  BackgroundActivityCounts,
  BackgroundActivityKindGroups,
} from "../../lib/session/background-activity";
import type { BackgroundActivityControls } from "./use-activity-actions";
import type { OpenJobOutput } from "./use-job-output";

export type BackgroundActivityValue = {
  readonly activities: SessionBackgroundActivities | undefined;
  /** Active Run Progress snapshot for the live Run, when present. */
  readonly runProgress?: RunProgressSnapshot;
  /** Whether the first aggregate read finished. */
  readonly loaded: boolean;
  readonly counts: BackgroundActivityCounts;
  readonly groups: BackgroundActivityKindGroups;
  readonly controls: BackgroundActivityControls;
  readonly openJobOutput: OpenJobOutput;
  readonly refresh: () => void;
  /** Open the session panel on the background activity view. */
  readonly openPanel: () => void;
  /** Name one subagent in the address, so the panel draws its `Subagent View`. */
  readonly selectSubagent: (subagentSessionId: string) => void;
};

const BackgroundActivityContext =
  React.createContext<BackgroundActivityValue | null>(null);

export function BackgroundActivityProvider({
  children,
  value,
}: {
  readonly children: React.ReactNode;
  readonly value: BackgroundActivityValue;
}) {
  return (
    <BackgroundActivityContext.Provider value={value}>
      {children}
    </BackgroundActivityContext.Provider>
  );
}

/**
 * The value of the surface this component is drawn in, or `null` where none is.
 *
 * A record drawn outside a session — a Subagent View in a test, or one opened
 * from a surface that holds no activities — still draws its transcript; it only
 * cannot answer a held call.
 */
export function useOptionalBackgroundActivity(): BackgroundActivityValue | null {
  return React.useContext(BackgroundActivityContext);
}

export function useBackgroundActivity(): BackgroundActivityValue {
  const value = React.useContext(BackgroundActivityContext);

  if (value === null) {
    throw new Error(
      "Background activity is not available in this part of the session."
    );
  }

  return value;
}
