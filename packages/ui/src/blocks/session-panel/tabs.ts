/**
 * The types and the state operations of the panel's tabs.
 *
 * A tab is an instance, not a view type: one view can open more than one tab. A
 * files tab carries the file it has open and the name of its root, and a subagent
 * tab carries the session it reads, so that state follows the tab and two tabs
 * never share it. Each view variant carries only the state it owns. Only what a
 * unit test can reach belongs here.
 */
import type { ArtifactKind } from "@workspace/agent-client";
import type { PluginViewCsp, PluginViewTrust } from "@workspace/shared/plugin";

import type { FileOpenTarget } from "../markdown-link";

/** The views the panel can show. */
export type SessionPanelView =
  | "activity"
  | "artifact"
  | "artifacts"
  | "files"
  | "plugin-view"
  | "review"
  | "side"
  | "subagent"
  | "terminal";

/**
 * The views that open from the New Tab page with no other input.
 *
 * An artifact detail needs an artifact, a plugin-view needs a descriptor, and
 * a subagent needs a session id. Their commands carry that input, so the New
 * Tab page does not offer them directly in `PICKABLE_VIEWS`.
 */
export type OpenablePanelView = Exclude<
  SessionPanelView,
  "artifact" | "plugin-view" | "subagent"
>;

/** State carried by one docked Plugin View or `ui.panelTab` tab. */
export type PluginViewTabState = {
  readonly canonicalId: string;
  readonly viewId: string;
  readonly viewKey: string;
  readonly snapshotId?: string;
  readonly bindingId?: string;
  readonly title: string;
  readonly entry: string;
  readonly resourceUri?: string;
  readonly trust: PluginViewTrust;
  readonly serverKey?: string;
  readonly icon?: string;
  readonly csp?: PluginViewCsp;
  readonly permissions?: readonly string[];
  readonly rawFallbackText?: string;
};

/** The state of one artifact detail tab, a sibling of the Artifacts list tab. */
export type ArtifactTabState = {
  readonly artifactId: string;
  readonly kind: ArtifactKind;
  /** The old revision to keep showing from a chat request; absent for latest. */
  readonly pinnedRevisionId?: string;
  readonly pinnedRevisionNumber?: number;
  readonly title: string;
};

/**
 * A chat link's request to find one Artifact in the Artifacts view.
 *
 * The list highlights that Artifact and applies the requested revision when the
 * reader opens it. A new request is a new object, so it needs no sequence
 * number.
 */
export type ArtifactRequest = {
  readonly artifactId: string;
  readonly revisionId?: string;
  readonly revisionNumber?: number;
};

/** The state of the Artifacts list tab. */
export type ArtifactsTabState = {
  /** The Artifact a chat link asked the reader to find; absent otherwise. */
  readonly request?: ArtifactRequest;
};

/** The state of one files tab. */
export type FilesTabState = {
  /** The last open request from a chat link; the tree opens and selects it. */
  readonly request?: FileOpenTarget;
  /** The directory name of the workspace root; absent until the tree reads it. */
  readonly rootName: string | null;
  /** The open file and its highlighted range; the path is relative to the root. */
  readonly target: FileOpenTarget | null;
};

/** The state of one subagent tab. */
export type SubagentTabState = {
  /** The session id of the subagent. */
  readonly sessionId: string;
};

/**
 * The state of one Side Session tab.
 *
 * `sessionId` is null on the chooser page, which the new-tab menu opens: that
 * page lists the host's Side Sessions and starts a new one. A tab moves from the
 * chooser to one Side Session as soon as the reader picks one.
 */
export type SideTabState = {
  readonly sessionId: string | null;
  /** What the tab is called; absent until a list or a creation names it. */
  readonly title?: string;
};

/** One tab in the tab strip; `view: null` is a new-tab page. */
export type PanelTab =
  | { readonly id: string; readonly view: null }
  | { readonly id: string; readonly view: "activity" }
  | {
      readonly artifact: ArtifactTabState;
      readonly id: string;
      readonly view: "artifact";
    }
  | {
      readonly artifacts: ArtifactsTabState;
      readonly id: string;
      readonly view: "artifacts";
    }
  | {
      readonly files: FilesTabState;
      readonly id: string;
      readonly view: "files";
    }
  | {
      readonly id: string;
      readonly pluginView: PluginViewTabState;
      readonly view: "plugin-view";
    }
  | { readonly id: string; readonly view: "review" }
  | { readonly id: string; readonly side: SideTabState; readonly view: "side" }
  | {
      readonly id: string;
      readonly subagent: SubagentTabState;
      readonly view: "subagent";
    }
  | { readonly id: string; readonly view: "terminal" };

/** The panel state: tabs in open order, and the id of the active tab. */
export type PanelState = {
  readonly activeId: string;
  readonly tabs: readonly PanelTab[];
};

/** The panel operations; the caller makes the id of a new tab, so the reducer stays pure. */
export type PanelAction =
  | { readonly id: string; readonly type: "addTab" }
  | { readonly id: string; readonly type: "clearArtifactPin" }
  | { readonly id: string; readonly type: "clearArtifactRequest" }
  | { readonly type: "clearArtifactRequests" }
  | { readonly id: string; readonly type: "close" }
  | {
      readonly artifact: ArtifactTabState;
      readonly id: string;
      readonly type: "openArtifact";
    }
  | {
      readonly id: string;
      readonly request: FileOpenTarget;
      readonly type: "openFile";
    }
  | {
      readonly id: string;
      readonly pluginView: PluginViewTabState;
      readonly type: "openPluginView";
    }
  | { readonly id: string; readonly type: "select" }
  | {
      readonly id: string;
      readonly subagent: SubagentTabState;
      readonly type: "openSubagent";
    }
  | {
      readonly id: string;
      readonly side: SideTabState;
      readonly type: "openSide";
    }
  | {
      readonly id: string;
      readonly type: "openView";
      readonly view: OpenablePanelView;
    }
  | {
      readonly id: string;
      readonly request: ArtifactRequest;
      readonly type: "requestArtifact";
    }
  | {
      readonly id: string;
      readonly title: string;
      readonly type: "setSideTitle";
    }
  | {
      /**
       * Show a view that already has a tab, or open its first tab.
       *
       * A caller outside the panel asks for a view, not for a tab, so asking
       * twice must not collect two tabs of the same kind.
       */
      readonly id: string;
      readonly type: "showView";
      readonly view: OpenablePanelView;
    }
  | {
      readonly id: string;
      readonly path: string | null;
      readonly type: "selectFile";
    }
  | {
      readonly id: string;
      readonly name: string;
      readonly type: "setRootName";
    };

type FilesPanelTab = Extract<PanelTab, { readonly view: "files" }>;
type PluginViewPanelTab = Extract<PanelTab, { readonly view: "plugin-view" }>;
type ArtifactPanelTab = Extract<PanelTab, { readonly view: "artifact" }>;
type ArtifactsPanelTab = Extract<PanelTab, { readonly view: "artifacts" }>;
type SidePanelTab = Extract<PanelTab, { readonly view: "side" }>;
type SubagentPanelTab = Extract<PanelTab, { readonly view: "subagent" }>;

/** A new-tab page. */
function newTab(id: string): PanelTab {
  return { id, view: null };
}

/** The state of a files tab with nothing open yet. */
function emptyFiles(): FilesTabState {
  return { rootName: null, target: null };
}

/**
 * Build the tab for a view that opens with no other input.
 *
 * @param id - The tab's id.
 * @param view - The view to show.
 * @returns The new tab.
 */
function tabForView(id: string, view: OpenablePanelView): PanelTab {
  switch (view) {
    case "activity": {
      return { id, view };
    }
    case "artifacts": {
      return { artifacts: {}, id, view };
    }
    case "files": {
      return { files: emptyFiles(), id, view };
    }
    case "review": {
      return { id, view };
    }
    case "side": {
      // A Side Session view needs a session to read; the chooser page is
      // what the new-tab menu opens, and it asks for one.
      return { id, side: { sessionId: null }, view };
    }
    case "terminal": {
      return { id, view };
    }
    default: {
      const unhandled: never = view;
      return unhandled;
    }
  }
}

/**
 * The panel's initial state: one new-tab page.
 *
 * @param id - The id of that new-tab page.
 * @returns The initial state.
 */
export function initialPanelState(id: string): PanelState {
  return { activeId: id, tabs: [newTab(id)] };
}

/**
 * Put a tab in the first empty new-tab page; append it when there is none.
 *
 * @param tabs - The current tab list.
 * @param tab - The tab to put in.
 * @returns A new tab list; the input array is not changed.
 */
function placeTab(
  tabs: readonly PanelTab[],
  tab: PanelTab
): readonly PanelTab[] {
  const index = tabs.findIndex((item) => item.view === null);

  if (index === -1) {
    return [...tabs, tab];
  }

  const next = [...tabs];

  next[index] = tab;

  return next;
}

/**
 * Replace one tab in a list.
 *
 * @param tabs - The current tab list.
 * @param tab - The replacement, matched by id.
 * @returns A new tab list; the input list when no tab has that id.
 */
function replaceTab(
  tabs: readonly PanelTab[],
  tab: PanelTab
): readonly PanelTab[] {
  const index = tabs.findIndex((item) => item.id === tab.id);

  if (index === -1) {
    return tabs;
  }

  const next = [...tabs];

  next[index] = tab;

  return next;
}

/**
 * The target after the tree selects a file.
 *
 * Path and range change together. Selecting the same file again keeps its
 * range: a link jump also selects the file in the tree, and must not clear the
 * range the link just set. Another file carries only its path.
 */
function targetAfterSelect(
  current: FileOpenTarget | null,
  path: string | null
): FileOpenTarget | null {
  if (path === null) {
    return null;
  }

  return current?.path === path ? current : { path };
}

/** Clear the request of every artifacts tab that is not active. */
function keepActiveArtifactRequest(state: PanelState): PanelState {
  const hasInactiveRequest = state.tabs.some(
    (tab) =>
      tab.view === "artifacts" &&
      tab.id !== state.activeId &&
      tab.artifacts.request !== undefined
  );

  if (!hasInactiveRequest) {
    return state;
  }

  return {
    ...state,
    tabs: state.tabs.map((tab) =>
      tab.view === "artifacts" &&
      tab.id !== state.activeId &&
      tab.artifacts.request !== undefined
        ? { ...tab, artifacts: {} }
        : tab
    ),
  };
}

/**
 * Apply one panel operation.
 *
 * @param state - The current state.
 * @param action - The operation to apply.
 * @returns The new state; the input state when the operation does not apply.
 */
export function panelReducer(
  state: PanelState,
  action: PanelAction
): PanelState {
  return keepActiveArtifactRequest(reducePanel(state, action));
}

function reducePanel(state: PanelState, action: PanelAction): PanelState {
  switch (action.type) {
    case "addTab": {
      const placeholder = state.tabs.find((tab) => tab.view === null);

      if (placeholder !== undefined) {
        return { ...state, activeId: placeholder.id };
      }

      return {
        activeId: action.id,
        tabs: [...state.tabs, newTab(action.id)],
      };
    }
    case "openArtifact": {
      const open = state.tabs.find(
        (tab): tab is ArtifactPanelTab =>
          tab.view === "artifact" &&
          tab.artifact.artifactId === action.artifact.artifactId
      );

      if (open !== undefined) {
        return {
          ...state,
          activeId: open.id,
          tabs: replaceTab(state.tabs, { ...open, artifact: action.artifact }),
        };
      }

      return {
        activeId: action.id,
        tabs: placeTab(state.tabs, {
          artifact: action.artifact,
          id: action.id,
          view: "artifact",
        }),
      };
    }
    case "clearArtifactPin": {
      const tab = state.tabs.find(
        (item): item is ArtifactPanelTab =>
          item.id === action.id && item.view === "artifact"
      );

      if (tab === undefined) {
        return state;
      }

      return {
        ...state,
        tabs: replaceTab(state.tabs, {
          ...tab,
          artifact: {
            artifactId: tab.artifact.artifactId,
            kind: tab.artifact.kind,
            title: tab.artifact.title,
          },
        }),
      };
    }
    case "clearArtifactRequest": {
      const tab = state.tabs.find(
        (item): item is ArtifactsPanelTab =>
          item.id === action.id && item.view === "artifacts"
      );

      if (tab === undefined || tab.artifacts.request === undefined) {
        return state;
      }

      return {
        ...state,
        tabs: replaceTab(state.tabs, { ...tab, artifacts: {} }),
      };
    }
    case "clearArtifactRequests": {
      if (
        !state.tabs.some(
          (tab) =>
            tab.view === "artifacts" && tab.artifacts.request !== undefined
        )
      ) {
        return state;
      }

      return {
        ...state,
        tabs: state.tabs.map((tab) =>
          tab.view === "artifacts" && tab.artifacts.request !== undefined
            ? { ...tab, artifacts: {} }
            : tab
        ),
      };
    }
    case "openView": {
      return {
        activeId: action.id,
        tabs: placeTab(state.tabs, tabForView(action.id, action.view)),
      };
    }
    case "requestArtifact": {
      const open = state.tabs.find(
        (tab): tab is ArtifactsPanelTab => tab.view === "artifacts"
      );

      if (open !== undefined) {
        return {
          activeId: open.id,
          tabs: replaceTab(state.tabs, {
            ...open,
            artifacts: { request: action.request },
          }),
        };
      }

      return {
        activeId: action.id,
        tabs: placeTab(state.tabs, {
          artifacts: { request: action.request },
          id: action.id,
          view: "artifacts",
        }),
      };
    }
    case "showView": {
      const open = state.tabs.find((tab) => tab.view === action.view);

      if (open !== undefined) {
        return { ...state, activeId: open.id };
      }

      return reducePanel(state, {
        id: action.id,
        type: "openView",
        view: action.view,
      });
    }
    case "openPluginView": {
      const open = state.tabs.find(
        (tab): tab is PluginViewPanelTab =>
          tab.view === "plugin-view" &&
          tab.pluginView.viewKey === action.pluginView.viewKey
      );
      if (open !== undefined) {
        return {
          ...state,
          activeId: open.id,
          tabs: replaceTab(state.tabs, {
            ...open,
            pluginView: action.pluginView,
          }),
        };
      }
      return {
        activeId: action.id,
        tabs: placeTab(state.tabs, {
          id: action.id,
          pluginView: action.pluginView,
          view: "plugin-view",
        }),
      };
    }
    case "openFile": {
      const active = state.tabs.find((tab) => tab.id === state.activeId);
      const existing: FilesPanelTab | undefined =
        active?.view === "files"
          ? active
          : state.tabs.find(
              (tab): tab is FilesPanelTab => tab.view === "files"
            );
      const base: FilesPanelTab =
        existing ??
        ({
          files: emptyFiles(),
          id: action.id,
          view: "files",
        } satisfies FilesPanelTab);
      const opened: FilesPanelTab = {
        ...base,
        files: {
          ...base.files,
          request: action.request,
          target: action.request,
        },
      };

      return {
        activeId: opened.id,
        tabs:
          existing === undefined
            ? placeTab(state.tabs, opened)
            : replaceTab(state.tabs, opened),
      };
    }
    case "openSubagent": {
      // One tab per subagent: an open one is selected instead of opened again,
      // so a reader never collects two tabs for one subagent.
      const open = state.tabs.find(
        (tab): tab is SubagentPanelTab =>
          tab.view === "subagent" &&
          tab.subagent.sessionId === action.subagent.sessionId
      );

      if (open !== undefined) {
        if (
          open.id === state.activeId &&
          open.subagent.sessionId === action.subagent.sessionId
        ) {
          return state;
        }

        return {
          activeId: open.id,
          tabs: replaceTab(state.tabs, { ...open, subagent: action.subagent }),
        };
      }

      return {
        activeId: action.id,
        tabs: placeTab(state.tabs, {
          id: action.id,
          subagent: action.subagent,
          view: "subagent",
        }),
      };
    }
    case "openSide": {
      // One tab per Side Session, the same rule a subagent follows. A chooser
      // tab becomes the chosen session instead of collecting a second tab, so
      // picking from the new-tab page leaves nothing behind.
      const open = state.tabs.find(
        (tab): tab is SidePanelTab =>
          tab.view === "side" && tab.side.sessionId === action.side.sessionId
      );

      if (open !== undefined) {
        return {
          activeId: open.id,
          tabs: replaceTab(state.tabs, {
            ...open,
            // A request that only names the session keeps a known title.
            side: { ...open.side, ...action.side },
          }),
        };
      }

      const chooser = state.tabs.find(
        (tab): tab is SidePanelTab =>
          tab.view === "side" && tab.side.sessionId === null
      );

      if (chooser !== undefined) {
        return {
          activeId: chooser.id,
          tabs: replaceTab(state.tabs, {
            ...chooser,
            side: { ...chooser.side, ...action.side },
          }),
        };
      }

      return {
        activeId: action.id,
        tabs: placeTab(state.tabs, {
          id: action.id,
          side: action.side,
          view: "side",
        }),
      };
    }
    case "setSideTitle": {
      const tab = state.tabs.find(
        (item): item is SidePanelTab =>
          item.id === action.id && item.view === "side"
      );

      if (tab === undefined || tab.side.title === action.title) {
        return state;
      }

      return {
        ...state,
        tabs: replaceTab(state.tabs, {
          ...tab,
          side: { ...tab.side, title: action.title },
        }),
      };
    }
    case "select": {
      if (!state.tabs.some((tab) => tab.id === action.id)) {
        return state;
      }

      return { ...state, activeId: action.id };
    }
    case "close": {
      const index = state.tabs.findIndex((tab) => tab.id === action.id);

      if (index === -1) {
        return state;
      }

      const tabs = state.tabs.filter((tab) => tab.id !== action.id);

      if (tabs.length === 0) {
        // All tabs closed: return to one new-tab page.
        return initialPanelState(action.id);
      }

      return {
        activeId:
          state.activeId === action.id
            ? (tabs[Math.min(index, tabs.length - 1)]?.id ?? action.id)
            : state.activeId,
        tabs,
      };
    }
    case "selectFile": {
      const tab = state.tabs.find((item) => item.id === action.id);

      if (tab === undefined || tab.view !== "files") {
        return state;
      }

      const { files } = tab;
      const target = targetAfterSelect(files.target, action.path);

      if (target === files.target) {
        return state;
      }

      return {
        ...state,
        tabs: replaceTab(state.tabs, {
          ...tab,
          files: { ...files, target },
        }),
      };
    }
    case "setRootName": {
      const tab = state.tabs.find((item) => item.id === action.id);

      if (tab === undefined || tab.view !== "files") {
        return state;
      }

      const { files } = tab;

      if (files.rootName === action.name) {
        return state;
      }

      return {
        ...state,
        tabs: replaceTab(state.tabs, {
          ...tab,
          files: { ...files, rootName: action.name },
        }),
      };
    }
    default: {
      return state;
    }
  }
}
