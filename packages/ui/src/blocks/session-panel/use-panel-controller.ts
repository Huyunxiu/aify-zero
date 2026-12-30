/**
 * The controller of the session panel.
 *
 * The session owns one controller: the tab state, the open state, and the
 * commands the session, the conversation, and the panel call directly. The
 * address hook is the only place that writes a selection to the query string.
 * A selection that the address already names when the session mounts opens its
 * tab at once; a later address change opens the named tab too, without a
 * request prop or an effect that copies it into the tab state. See ADR 0075.
 */
import * as React from "react";

import {
  useSideAddress,
  useSubagentAddress,
} from "../../hooks/use-selection-address";
import type { FileOpenTarget } from "../transcript/markdown-link";
import type {
  DeliverableRequest,
  DeliverableTabState,
  OpenablePanelView,
  PanelState,
  PluginViewTabState,
  TraceTabState,
} from "./tabs";
import { initialPanelState, panelReducer } from "./tabs";

/** The tab state and the commands of the session panel. */
export type PanelController = {
  readonly state: PanelState;
  /** Whether the panel is expanded. */
  readonly open: boolean;
  /** Whether the panel started expanded, so its first layout can match. */
  readonly initiallyOpen: boolean;
  /** The subagent the address names; the opener marks this row as selected. */
  readonly selectedSubagentSessionId: string | undefined;
  /** Open or close the panel. Closing discards an unopened request. */
  readonly setOpen: (open: boolean) => void;
  /** Close the panel through its close button. */
  readonly closePanel: () => void;
  /** Keep the open new-tab page, or add one when none exists. */
  readonly addTab: () => void;
  readonly selectTab: (id: string) => void;
  /** Turn a new-tab page into the view the reader picked. */
  readonly openView: (id: string, view: OpenablePanelView) => void;
  /** Show a file a chat link or a Side Session names. */
  readonly openFile: (target: FileOpenTarget) => void;
  /** Show the background activity view. */
  readonly openActivity: () => void;
  /** Find an Output a chat link names in the Outputs view. */
  readonly openDeliverable: (request: DeliverableRequest) => void;
  /** Open or select the detail tab of an Output. */
  readonly openDeliverableDetail: (deliverable: DeliverableTabState) => void;
  readonly clearDeliverablePin: (id: string) => void;
  readonly clearDeliverableRequest: (id: string) => void;
  /** Record the title a Side Session learned for its tab. */
  readonly setSideTitle: (id: string, title: string) => void;
  /** Open or select a docked Plugin View tab, deduplicated by `viewKey`. */
  readonly openPluginView: (view: PluginViewTabState) => void;
  /** Open or select the Trace View tab, optionally focusing one turn or span. */
  readonly openTrace: (target?: TraceTabState) => void;
  /** Clear a consumed focus request on a Trace View tab. */
  readonly clearTraceFocus: (id: string) => void;
  /** Open or select a Side Session tab, and name it in the address. */
  readonly openSide: (sideSessionId: string) => void;
  /** Open or select a subagent tab, and name it in the address. */
  readonly openSubagent: (subagentSessionId: string) => void;
  /**
   * Open or select a subagent tab inside this panel without touching the
   * address: a nested click in a Side Session belongs to that record.
   */
  readonly openSubagentInPanel: (subagentSessionId: string) => void;
  /** Close a tab through its close button; the last tab closes the panel. */
  readonly closeTab: (id: string) => void;
  /**
   * Drop a tab because the record it shows is gone.
   *
   * This is what Promote and Delete of a Side Session call. It clears an
   * address that names the dropped Side Session, and leaves the panel open.
   */
  readonly dropTab: (id: string) => void;
  readonly selectFile: (id: string, path: string | null) => void;
  readonly setRootName: (id: string, name: string) => void;
};

export function usePanelController(
  sessionId: string | undefined
): PanelController {
  const sideAddress = useSideAddress();
  const subagentAddress = useSubagentAddress();
  const sideId = sideAddress.selectedSideSessionId;
  const subagentId = subagentAddress.selectedSubagentSessionId;

  // Commands read the newest address operations, so a command captured by a
  // child stays correct after the search changes.
  const addresses = React.useRef({ sideAddress, subagentAddress });
  addresses.current = { sideAddress, subagentAddress };
  const selectedIds = React.useRef({ sideId, subagentId });
  selectedIds.current = { sideId, subagentId };

  const counter = React.useRef(0);
  const nextId = React.useCallback((): string => {
    counter.current += 1;
    return `tab-${counter.current}`;
  }, []);

  const [state, dispatch] = React.useReducer(panelReducer, undefined, () => {
    let initial = initialPanelState(nextId());

    if (sideId !== undefined) {
      initial = panelReducer(initial, {
        id: nextId(),
        side: { sessionId: sideId },
        type: "openSide",
      });
    }

    if (subagentId !== undefined) {
      initial = panelReducer(initial, {
        id: nextId(),
        subagent: { sessionId: subagentId },
        type: "openSubagent",
      });
    }

    return initial;
  });
  const [initiallyOpen] = React.useState(
    () => sideId !== undefined || subagentId !== undefined
  );
  const [open, setOpenState] = React.useState(initiallyOpen);
  // Commands read the current tabs without becoming a new function on every
  // tab change.
  const stateRef = React.useRef(state);
  stateRef.current = state;

  // The address is also changed outside a command: Back and Forward move it,
  // and the redirect of a Side Session notification names its host and side in
  // one address. A newly named record opens its tab; clearing the address
  // leaves the tab where the reader put it.
  const [seenAddress, setSeenAddress] = React.useState({
    side: sideId,
    subagent: subagentId,
  });

  if (seenAddress.side !== sideId || seenAddress.subagent !== subagentId) {
    setSeenAddress({ side: sideId, subagent: subagentId });

    if (sideId !== undefined && seenAddress.side !== sideId) {
      dispatch({
        id: nextId(),
        side: { sessionId: sideId },
        type: "openSide",
      });
      setOpenState(true);
    }

    if (subagentId !== undefined && seenAddress.subagent !== subagentId) {
      dispatch({
        id: nextId(),
        subagent: { sessionId: subagentId },
        type: "openSubagent",
      });
      setOpenState(true);
    }
  }

  const setOpen = React.useCallback((next: boolean) => {
    setOpenState(next);

    if (!next) {
      dispatch({ type: "clearDeliverableRequests" });
    }
  }, []);

  const closePanel = React.useCallback(() => {
    setOpen(false);
  }, [setOpen]);

  const addTab = React.useCallback(() => {
    dispatch({ id: nextId(), type: "addTab" });
  }, [nextId]);

  const selectTab = React.useCallback((id: string) => {
    dispatch({ id, type: "select" });
  }, []);

  const openView = React.useCallback((id: string, view: OpenablePanelView) => {
    dispatch({ id, type: "openView", view });
  }, []);

  const openFile = React.useCallback(
    (request: FileOpenTarget) => {
      if (sessionId === undefined) {
        return;
      }

      dispatch({ id: nextId(), request, type: "openFile" });
      setOpenState(true);
    },
    [nextId, sessionId]
  );

  const openActivity = React.useCallback(() => {
    dispatch({ id: nextId(), type: "showView", view: "activity" });
    setOpenState(true);
  }, [nextId]);

  const openDeliverable = React.useCallback(
    (request: DeliverableRequest) => {
      if (sessionId === undefined) {
        return;
      }

      dispatch({ id: nextId(), request, type: "requestDeliverable" });
      setOpenState(true);
    },
    [nextId, sessionId]
  );

  const openDeliverableDetail = React.useCallback(
    (deliverable: DeliverableTabState) => {
      dispatch({ deliverable, id: nextId(), type: "openDeliverable" });
    },
    [nextId]
  );

  const openPluginView = React.useCallback(
    (pluginView: PluginViewTabState) => {
      dispatch({ id: nextId(), pluginView, type: "openPluginView" });
      setOpenState(true);
    },
    [nextId]
  );

  const clearDeliverablePin = React.useCallback((id: string) => {
    dispatch({ id, type: "clearDeliverablePin" });
  }, []);

  const clearDeliverableRequest = React.useCallback((id: string) => {
    dispatch({ id, type: "clearDeliverableRequest" });
  }, []);

  const setSideTitle = React.useCallback((id: string, title: string) => {
    dispatch({ id, title, type: "setSideTitle" });
  }, []);

  const clearTraceFocus = React.useCallback((id: string) => {
    dispatch({ id, type: "clearTraceFocus" });
  }, []);

  const openTrace = React.useCallback(
    (trace?: TraceTabState) => {
      if (sessionId === undefined) {
        return;
      }

      dispatch({
        id: nextId(),
        ...(trace === undefined ? {} : { trace }),
        type: "openTrace",
      });
      setOpenState(true);
    },
    [nextId, sessionId]
  );

  const openSide = React.useCallback(
    (targetSideId: string) => {
      dispatch({
        id: nextId(),
        side: { sessionId: targetSideId },
        type: "openSide",
      });
      setOpenState(true);
      addresses.current.sideAddress.select(targetSideId);
    },
    [nextId]
  );

  const openSubagent = React.useCallback(
    (targetSubagentId: string) => {
      dispatch({
        id: nextId(),
        subagent: { sessionId: targetSubagentId },
        type: "openSubagent",
      });
      setOpenState(true);
      addresses.current.subagentAddress.select(targetSubagentId);
    },
    [nextId]
  );

  const openSubagentInPanel = React.useCallback(
    (targetSubagentId: string) => {
      dispatch({
        id: nextId(),
        subagent: { sessionId: targetSubagentId },
        type: "openSubagent",
      });
      setOpenState(true);
    },
    [nextId]
  );

  /** Clear an address that names the tab being closed. */
  const releaseAddress = React.useCallback((id: string) => {
    const closing = stateRef.current.tabs.find((tab) => tab.id === id);

    if (
      closing?.view === "side" &&
      closing.side.sessionId !== null &&
      closing.side.sessionId === selectedIds.current.sideId
    ) {
      addresses.current.sideAddress.clear();
    }

    if (
      closing?.view === "subagent" &&
      closing.subagent.sessionId === selectedIds.current.subagentId
    ) {
      addresses.current.subagentAddress.clear();
    }
  }, []);

  const closeTab = React.useCallback(
    (id: string) => {
      if (stateRef.current.tabs.length === 1) {
        setOpen(false);
      }

      dispatch({ id, type: "close" });
      releaseAddress(id);
    },
    [releaseAddress, setOpen]
  );

  const dropTab = React.useCallback(
    (id: string) => {
      dispatch({ id, type: "close" });
      releaseAddress(id);
    },
    [releaseAddress]
  );

  const selectFile = React.useCallback((id: string, path: string | null) => {
    dispatch({ id, path, type: "selectFile" });
  }, []);

  const setRootName = React.useCallback((id: string, name: string) => {
    dispatch({ id, name, type: "setRootName" });
  }, []);

  return {
    addTab,
    clearDeliverablePin,
    clearDeliverableRequest,
    clearTraceFocus,
    closePanel,
    closeTab,
    dropTab,
    initiallyOpen,
    open,
    openActivity,
    openDeliverable,
    openDeliverableDetail,
    openFile,
    openPluginView,
    openSide,
    openSubagent,
    openSubagentInPanel,
    openTrace,
    openView,
    selectFile,
    selectTab,
    selectedSubagentSessionId: subagentId,
    setOpen,
    setRootName,
    setSideTitle,
    state,
  };
}
