/**
 * The identity of each subagent tab, read from the parent record.
 *
 * The description that the `task` call wrote is the title of the subagent tab,
 * and its Delegated Bot is the face beside the tab's record. Both live in the
 * parent conversation's turns, which the conversation client holds. Reading
 * them here keeps the tab state limited to the subagent session id: a tab
 * opened before the record names the call shows its name as soon as the record
 * supplies it, without a state copy or an effect.
 */
import type { AgentToolSet, AgentTurn } from "@workspace/agent-client";
import * as React from "react";

import type { SessionClient } from "../../lib/session/session-client";
import { findSubagentIdentity } from "../../lib/session/subagent-call";
import type { SubagentIdentity } from "../../lib/session/subagent-call";
import type { PanelTab } from "./tabs";

const NO_IDENTITIES: ReadonlyMap<string, SubagentIdentity> = new Map();

type Turns = readonly AgentTurn<AgentToolSet>[];

/** Whether two identities name the same call and Delegated Bot. */
function sameIdentity(a: SubagentIdentity, b: SubagentIdentity): boolean {
  return (
    a.title === b.title &&
    a.delegateBot?.id === b.delegateBot?.id &&
    a.delegateBot?.name === b.delegateBot?.name &&
    a.delegateBot?.avatarPath === b.delegateBot?.avatarPath
  );
}

/**
 * The identity of every subagent that has an open tab, keyed by session id.
 *
 * The map keeps the same object while the facts it holds do not change, so a
 * parent token that does not touch the name does not re-render the panel.
 */
export function useSubagentIdentities(
  client: SessionClient,
  tabs: readonly PanelTab[]
): ReadonlyMap<string, SubagentIdentity> {
  const subagentIds = React.useMemo(() => {
    const ids: string[] = [];

    for (const tab of tabs) {
      if (tab.view === "subagent") {
        ids.push(tab.subagent.sessionId);
      }
    }

    return ids;
  }, [tabs]);
  const key = subagentIds.join("\n");
  const cache = React.useRef<{
    identities: ReadonlyMap<string, SubagentIdentity>;
    key: string;
    turns: Turns | undefined;
  }>({ identities: NO_IDENTITIES, key: "", turns: undefined });

  const subscribe = React.useCallback(
    (onStoreChange: () => void) => client.subscribe(onStoreChange),
    [client]
  );

  const getSnapshot = React.useCallback((): ReadonlyMap<
    string,
    SubagentIdentity
  > => {
    if (key === "") {
      return NO_IDENTITIES;
    }

    const turns = client.getTurns();
    const cached = cache.current;

    if (cached.key === key && cached.turns === turns) {
      return cached.identities;
    }

    const sameKey = cached.key === key;
    let changed = !sameKey || cached.identities.size !== subagentIds.length;
    const next = new Map<string, SubagentIdentity>();

    for (const id of subagentIds) {
      const previous = sameKey ? cached.identities.get(id) : undefined;
      const found = findSubagentIdentity(turns, id);
      const identity =
        previous !== undefined && sameIdentity(previous, found)
          ? previous
          : found;

      if (previous !== identity) {
        changed = true;
      }

      next.set(id, identity);
    }

    const identities = changed ? next : cached.identities;

    cache.current = { identities, key, turns };
    return identities;
  }, [client, key, subagentIds]);

  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
