import { describe, expect, test } from "vitest";

import {
  initialPanelState,
  panelReducer,
} from "../src/blocks/session-panel/tabs";
import type { PanelAction, PanelState } from "../src/blocks/session-panel/tabs";

/** 依次执行多个操作。 */
function run(state: PanelState, ...actions: PanelAction[]): PanelState {
  let current = state;

  for (const action of actions) {
    current = panelReducer(current, action);
  }

  return current;
}

/** 一个标签的文件状态。 */
function filesOf(state: PanelState, id: string) {
  return state.tabs.find((tab) => tab.id === id)?.files;
}

/** 标签栏当前的值。 */
function idsOf(state: PanelState): string[] {
  return state.tabs.map((tab) => tab.id);
}

describe("panel tabs", () => {
  test("clicking a subagent opens a tab for it", () => {
    const state = panelReducer(initialPanelState("new"), {
      id: "agent",
      subagent: { sessionId: "child-1", title: "Explore the parser" },
      type: "openSubagent",
    });

    expect(state.activeId).toBe("agent");
    expect(state.tabs).toStrictEqual([
      {
        artifact: null,
        files: null,
        id: "agent",
        side: null,
        subagent: { sessionId: "child-1", title: "Explore the parser" },
        view: "subagent",
      },
    ]);
  });

  test("showing a view selects the open tab instead of opening a second one", () => {
    const state = run(
      initialPanelState("new"),
      { id: "activity", type: "openView", view: "activity" },
      { id: "files", type: "openView", view: "files" },
      { id: "ask", type: "showView", view: "activity" }
    );

    expect(state.activeId).toBe("activity");
    expect(idsOf(state)).toStrictEqual(["activity", "files"]);
  });

  test("showing a view with no tab opens its first one", () => {
    const state = panelReducer(initialPanelState("new"), {
      id: "activity",
      type: "showView",
      view: "activity",
    });

    expect(state.activeId).toBe("activity");
    expect(state.tabs).toStrictEqual([
      {
        artifact: null,
        files: null,
        id: "activity",
        side: null,
        subagent: null,
        view: "activity",
      },
    ]);
  });

  test("choosing a view turns the new-tab page into that view", () => {
    const state = panelReducer(initialPanelState("new"), {
      id: "new",
      type: "openView",
      view: "files",
    });

    expect(state.activeId).toBe("new");
    expect(state.tabs).toStrictEqual([
      {
        artifact: null,
        files: null,
        id: "new",
        side: null,
        subagent: null,
        view: "files",
      },
    ]);
  });

  test("the same view can open more than once", () => {
    const state = run(
      initialPanelState("new"),
      { id: "a", type: "openView", view: "files" },
      { id: "b", type: "addTab" },
      { id: "b", type: "openView", view: "files" }
    );

    expect(idsOf(state)).toStrictEqual(["a", "b"]);
    expect(state.tabs.map((tab) => tab.view)).toStrictEqual(["files", "files"]);
    expect(state.activeId).toBe("b");
  });

  test("clicking the same subagent again returns to its own tab", () => {
    const state = run(
      initialPanelState("new"),
      {
        id: "a",
        subagent: { sessionId: "child-1", title: "Explore the parser" },
        type: "openSubagent",
      },
      {
        id: "b",
        subagent: { sessionId: "child-2", title: "Review the tests" },
        type: "openSubagent",
      },
      {
        id: "c",
        subagent: { sessionId: "child-1", title: "Explore the parser" },
        type: "openSubagent",
      }
    );

    expect(idsOf(state)).toStrictEqual(["a", "b"]);
    expect(state.activeId).toBe("a");
  });

  test("a tab opened cold picks up the name when the record supplies it", () => {
    const state = run(
      initialPanelState("new"),
      { id: "a", subagent: { sessionId: "child-1" }, type: "openSubagent" },
      {
        id: "b",
        subagent: { sessionId: "child-1", title: "Explore the parser" },
        type: "openSubagent",
      }
    );

    expect(idsOf(state)).toStrictEqual(["a"]);
    expect(state.activeId).toBe("a");
    expect(state.tabs[0]?.subagent?.title).toBe("Explore the parser");
  });

  test("a Side Session opens its own tab", () => {
    const state = panelReducer(initialPanelState("new"), {
      id: "a",
      side: { sessionId: "side-1" },
      type: "openSide",
    });

    expect(state.activeId).toBe("a");
    expect(state.tabs).toStrictEqual([
      {
        artifact: null,
        files: null,
        id: "a",
        side: { sessionId: "side-1" },
        subagent: null,
        view: "side",
      },
    ]);
  });

  test("the chooser page becomes the chosen Side Session", () => {
    const state = run(
      initialPanelState("new"),
      { id: "new", type: "openView", view: "side" },
      { id: "a", side: { sessionId: "side-1" }, type: "openSide" }
    );

    expect(idsOf(state)).toStrictEqual(["new"]);
    expect(state.activeId).toBe("new");
    expect(state.tabs[0]?.side).toStrictEqual({ sessionId: "side-1" });
  });

  test("clicking the same Side Session returns to its own tab", () => {
    const state = run(
      initialPanelState("new"),
      { id: "a", side: { sessionId: "side-1" }, type: "openSide" },
      { id: "b", side: { sessionId: "side-2" }, type: "openSide" },
      { id: "c", side: { sessionId: "side-1" }, type: "openSide" }
    );

    expect(idsOf(state)).toStrictEqual(["a", "b"]);
    expect(state.activeId).toBe("a");
  });

  test("addTab keeps a single empty page", () => {
    const state = run(initialPanelState("new"), { id: "next", type: "addTab" });

    expect(idsOf(state)).toStrictEqual(["new"]);
    expect(state.activeId).toBe("new");
  });

  test("closing the active tab activates a neighbor", () => {
    const state = run(
      initialPanelState("new"),
      { id: "a", type: "openView", view: "files" },
      { id: "b", type: "openView", view: "terminal" },
      { id: "c", type: "openView", view: "review" },
      { id: "b", type: "select" },
      { id: "b", type: "close" }
    );

    expect(idsOf(state)).toStrictEqual(["a", "c"]);
    expect(state.activeId).toBe("c");
  });

  test("closing the last tab returns to a new-tab page", () => {
    const state = run(
      initialPanelState("new"),
      { id: "a", type: "openView", view: "files" },
      { id: "a", type: "close" }
    );

    expect(state.tabs).toStrictEqual([
      {
        artifact: null,
        files: null,
        id: "a",
        side: null,
        subagent: null,
        view: null,
      },
    ]);
    expect(state.activeId).toBe("a");
  });

  test("a file link opens in the active files tab", () => {
    const request = { path: "src/a.ts" };
    const state = run(
      initialPanelState("new"),
      { id: "a", type: "openView", view: "files" },
      { id: "b", type: "openView", view: "terminal" },
      { id: "a", type: "select" },
      { id: "next", request, type: "openFile" }
    );

    expect(idsOf(state)).toStrictEqual(["a", "b"]);
    expect(state.activeId).toBe("a");
    expect(filesOf(state, "a")?.target).toBe(request);
    expect(filesOf(state, "a")?.request).toBe(request);
  });

  test("a file link falls back to the first files tab", () => {
    const request = { path: "src/b.ts" };
    const state = run(
      initialPanelState("new"),
      { id: "a", type: "openView", view: "files" },
      { id: "b", type: "openView", view: "terminal" },
      { id: "next", request, type: "openFile" }
    );

    expect(idsOf(state)).toStrictEqual(["a", "b"]);
    expect(state.activeId).toBe("a");
    expect(filesOf(state, "a")?.request).toBe(request);
    expect(filesOf(state, "b")).toBeNull();
  });

  test("a file link opens a files tab when none exists", () => {
    const request = { path: "src/c.ts" };
    const state = run(
      initialPanelState("new"),
      { id: "review", type: "openView", view: "review" },
      { id: "next", type: "addTab" },
      { id: "files", request, type: "openFile" }
    );

    expect(idsOf(state)).toStrictEqual(["review", "files"]);
    expect(state.activeId).toBe("files");
    expect(filesOf(state, "files")?.target).toBe(request);
  });

  test("a file link keeps the root name already loaded", () => {
    const state = run(
      initialPanelState("new"),
      { id: "a", type: "openView", view: "files" },
      { id: "a", name: "aify-zero", type: "setRootName" },
      { id: "next", request: { path: "src/a.ts" }, type: "openFile" }
    );

    expect(filesOf(state, "a")?.rootName).toBe("aify-zero");
  });

  test("file tabs keep their own target", () => {
    const state = run(
      initialPanelState("new"),
      { id: "a", type: "openView", view: "files" },
      { id: "b", type: "addTab" },
      { id: "b", type: "openView", view: "files" },
      { id: "a", path: "src/a.ts", type: "selectFile" }
    );

    expect(filesOf(state, "a")?.target).toStrictEqual({ path: "src/a.ts" });
    expect(filesOf(state, "b")).toBeNull();
  });

  test("selecting the same file keeps its range", () => {
    const request = { endLine: 3, line: 1, path: "src/a.ts" };
    const state = run(
      initialPanelState("new"),
      { id: "a", type: "openView", view: "files" },
      { id: "next", request, type: "openFile" },
      { id: "a", path: "src/a.ts", type: "selectFile" }
    );

    expect(filesOf(state, "a")?.target).toBe(request);
  });

  test("closing a files tab drops its state", () => {
    const state = run(
      initialPanelState("new"),
      { id: "a", type: "openView", view: "files" },
      { id: "b", type: "openView", view: "terminal" },
      { id: "a", path: "src/a.ts", type: "selectFile" },
      { id: "a", type: "close" }
    );

    expect(idsOf(state)).toStrictEqual(["b"]);
    expect(filesOf(state, "a")).toBeUndefined();
  });
});
