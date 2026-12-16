/**
 * The types and the state operations of the panel's tabs.
 *
 * A tab is an instance, not a view type: one view can open more than one tab. A
 * files tab carries the file it has open and the name of its root, and a subagent
 * tab carries the session it reads, so that state follows the tab and two tabs
 * never share it. Only what a unit test can reach belongs here.
 */
import type {
  ArtifactKind,
  SubagentDelegateBot,
} from "@workspace/agent-client";

import type { FileOpenTarget } from "../markdown-link";
import { targetAfterSelect } from "./target";

/** 面板能打开的视图类型。 */
export type SessionPanelView =
  | "activity"
  | "artifact"
  | "artifacts"
  | "files"
  | "review"
  | "side"
  | "subagent"
  | "terminal";

/** The state of one artifact detail tab, a sibling of the Artifacts list tab. */
export type ArtifactTabState = {
  readonly artifactId: string;
  readonly kind: ArtifactKind;
  /** The old revision to keep showing from a chat request; absent for latest. */
  readonly pinnedRevisionId?: string;
  readonly pinnedRevisionNumber?: number;
  readonly title: string;
};

/** 文件标签自己的状态。 */
export type FilesTabState = {
  /** 最近一次来自聊天链接的打开请求；树据此展开并选中。 */
  readonly request?: FileOpenTarget;
  /** 工作区根的目录名；没有打开文件时标签显示它。 */
  readonly rootName: string | null;
  /** 当前打开的文件和高亮区间；路径相对工作区根。 */
  readonly target: FileOpenTarget | null;
};

/** The state of one subagent tab. */
export type SubagentTabState = {
  /** The session id of the subagent. */
  readonly sessionId: string;
  /**
   * What this tab is called.
   *
   * It is the description of the `task` call, which became the title of the
   * subagent's row, so naming the tab costs no request.
   *
   * It is absent when the record cannot name the call — an address opened cold,
   * or one whose call is no longer in the record. The selection still stands, so
   * the tab falls back to the name of the view.
   */
  readonly title?: string;
  /** The custom Bot that ran it, so the record keeps its face and name. */
  readonly delegateBot?: SubagentDelegateBot;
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

/** 标签栏里的一个标签；`view` 为 null 时是新标签页。 */
export type PanelTab = {
  /** The state of an artifact detail tab; null for every other tab. */
  readonly artifact: ArtifactTabState | null;
  /** 文件标签的状态；其他标签为 null。 */
  readonly files: FilesTabState | null;
  readonly id: string;
  /** The state of a Side Session tab; null for every other tab. */
  readonly side: SideTabState | null;
  /** The state of a subagent tab; null for every other tab. */
  readonly subagent: SubagentTabState | null;
  readonly view: SessionPanelView | null;
};

/** 面板状态：标签按打开顺序排列，`activeId` 是当前标签。 */
export type PanelState = {
  readonly activeId: string;
  readonly tabs: readonly PanelTab[];
};

/** 面板操作；新标签的 id 由调用方生成，reducer 保持纯函数。 */
export type PanelAction =
  | { readonly id: string; readonly type: "addTab" }
  | { readonly id: string; readonly type: "clearArtifactPin" }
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
      readonly view: SessionPanelView;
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
      readonly view: SessionPanelView;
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

/** 一个空的新标签页。 */
function newTab(id: string): PanelTab {
  return {
    artifact: null,
    files: null,
    id,
    side: null,
    subagent: null,
    view: null,
  };
}

/**
 * 面板的初始状态：一个空的新标签页。
 *
 * @param id - 这个新标签页的 id。
 * @returns 初始状态。
 */
export function initialPanelState(id: string): PanelState {
  return { activeId: id, tabs: [newTab(id)] };
}

/**
 * 把标签放到第一个空闲的新标签页上；没有空闲位置就排到最后。
 *
 * @param tabs - 当前标签列表。
 * @param tab - 要放入的标签。
 * @returns 新的标签列表；原数组不改。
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
 * 换掉列表里的一个标签。
 *
 * @param tabs - 当前标签列表。
 * @param tab - 用来替换的标签，按 id 匹配。
 * @returns 新的标签列表；找不到时返回原列表。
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

/** 文件标签的当前状态；还没写过时是一个空状态。 */
function filesOf(tab: PanelTab): FilesTabState {
  return tab.files ?? { rootName: null, target: null };
}

/**
 * 处理一次面板操作。
 *
 * @param state - 当前状态。
 * @param action - 要执行的操作。
 * @returns 新的状态；操作不适用时返回原状态。
 */
export function panelReducer(
  state: PanelState,
  action: PanelAction
): PanelState {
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
        (tab) =>
          tab.view === "artifact" &&
          tab.artifact?.artifactId === action.artifact.artifactId
      );

      if (open !== undefined) {
        return {
          ...state,
          activeId: open.id,
          tabs: replaceTab(state.tabs, {
            ...open,
            artifact: action.artifact,
          }),
        };
      }

      return {
        activeId: action.id,
        tabs: placeTab(state.tabs, {
          artifact: action.artifact,
          files: null,
          id: action.id,
          side: null,
          subagent: null,
          view: "artifact",
        }),
      };
    }
    case "clearArtifactPin": {
      const tab = state.tabs.find(
        (item) =>
          item.id === action.id &&
          item.view === "artifact" &&
          item.artifact !== null
      );

      if (tab?.artifact === null || tab?.artifact === undefined) {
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
    case "openView": {
      return {
        activeId: action.id,
        tabs: placeTab(state.tabs, {
          artifact: null,
          files: null,
          id: action.id,
          // A Side Session view needs a session to read; the chooser page is
          // what the new-tab menu opens, and it asks for one.
          side: action.view === "side" ? { sessionId: null } : null,
          subagent: null,
          view: action.view,
        }),
      };
    }
    case "showView": {
      const open = state.tabs.find((tab) => tab.view === action.view);

      if (open !== undefined) {
        return { ...state, activeId: open.id };
      }

      return panelReducer(state, {
        id: action.id,
        type: "openView",
        view: action.view,
      });
    }
    case "openFile": {
      const active = state.tabs.find((tab) => tab.id === state.activeId);
      const existing =
        active?.view === "files"
          ? active
          : state.tabs.find((tab) => tab.view === "files");
      const tab: PanelTab = existing ?? {
        artifact: null,
        files: null,
        id: action.id,
        side: null,
        subagent: null,
        view: "files",
      };
      const opened: PanelTab = {
        ...tab,
        files: {
          ...filesOf(tab),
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
      // the same rule a file link follows, so a reader never collects two tabs
      // for one subagent. Its state is replaced with the one just asked for, so
      // a tab opened cold picks up the name as soon as the record supplies it.
      const open = state.tabs.find(
        (tab) =>
          tab.view === "subagent" &&
          tab.subagent?.sessionId === action.subagent.sessionId
      );

      if (open !== undefined) {
        return {
          activeId: open.id,
          tabs: replaceTab(state.tabs, { ...open, subagent: action.subagent }),
        };
      }

      return {
        activeId: action.id,
        tabs: placeTab(state.tabs, {
          artifact: null,
          files: null,
          id: action.id,
          side: null,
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
        (tab) =>
          tab.view === "side" && tab.side?.sessionId === action.side.sessionId
      );

      if (open !== undefined) {
        return {
          activeId: open.id,
          tabs: replaceTab(state.tabs, { ...open, side: action.side }),
        };
      }

      const chooser = state.tabs.find(
        (tab) => tab.view === "side" && tab.side?.sessionId === null
      );

      if (chooser !== undefined) {
        return {
          activeId: chooser.id,
          tabs: replaceTab(state.tabs, { ...chooser, side: action.side }),
        };
      }

      return {
        activeId: action.id,
        tabs: placeTab(state.tabs, {
          artifact: null,
          files: null,
          id: action.id,
          side: action.side,
          subagent: null,
          view: "side",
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
        // 所有标签都关闭了：回到一个空的新标签页。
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

      const files = filesOf(tab);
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

      const files = filesOf(tab);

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
