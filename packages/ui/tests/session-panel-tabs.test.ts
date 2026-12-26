import { describe, expect, test } from "vitest";

import {
  initialPanelState,
  panelReducer,
} from "../src/blocks/session-panel/tabs";
import type {
  FilesTabState,
  PanelAction,
  PanelState,
  SideTabState,
} from "../src/blocks/session-panel/tabs";

/** Apply several operations in order. */
function run(state: PanelState, ...actions: PanelAction[]): PanelState {
  let current = state;

  for (const action of actions) {
    current = panelReducer(current, action);
  }

  return current;
}

/** The files state of one tab; undefined when the tab is not a files tab. */
function filesOf(state: PanelState, id: string): FilesTabState | undefined {
  const tab = state.tabs.find((item) => item.id === id);
  return tab?.view === "files" ? tab.files : undefined;
}

/** The side state of one tab; undefined when the tab is not a side tab. */
function sideOf(state: PanelState, id: string): SideTabState | undefined {
  const tab = state.tabs.find((item) => item.id === id);
  return tab?.view === "side" ? tab.side : undefined;
}

/** The tab strip ids in order. */
function idsOf(state: PanelState): string[] {
  return state.tabs.map((tab) => tab.id);
}

describe("panel tabs", () => {
  test("clicking a subagent opens a tab for it", () => {
    const state = panelReducer(initialPanelState("new"), {
      id: "agent",
      subagent: { sessionId: "child-1" },
      type: "openSubagent",
    });

    expect(state.activeId).toBe("agent");
    expect(state.tabs).toStrictEqual([
      { id: "agent", subagent: { sessionId: "child-1" }, view: "subagent" },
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
    expect(state.tabs).toStrictEqual([{ id: "activity", view: "activity" }]);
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
        files: { rootName: null, target: null },
        id: "new",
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
        subagent: { sessionId: "child-1" },
        type: "openSubagent",
      },
      {
        id: "b",
        subagent: { sessionId: "child-2" },
        type: "openSubagent",
      },
      {
        id: "c",
        subagent: { sessionId: "child-1" },
        type: "openSubagent",
      }
    );

    expect(idsOf(state)).toStrictEqual(["a", "b"]);
    expect(state.activeId).toBe("a");
  });

  test("a Side Session opens its own tab", () => {
    const state = panelReducer(initialPanelState("new"), {
      id: "a",
      side: { sessionId: "side-1" },
      type: "openSide",
    });

    expect(state.activeId).toBe("a");
    expect(state.tabs).toStrictEqual([
      { id: "a", side: { sessionId: "side-1" }, view: "side" },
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
    expect(sideOf(state, "new")).toStrictEqual({ sessionId: "side-1" });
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

  test("naming an open Side Session again keeps its title", () => {
    const state = run(
      initialPanelState("new"),
      { id: "a", side: { sessionId: "side-1" }, type: "openSide" },
      { id: "a", title: "Cache warm-up", type: "setSideTitle" },
      { id: "a", side: { sessionId: "side-1" }, type: "openSide" }
    );

    expect(sideOf(state, "a")).toStrictEqual({
      sessionId: "side-1",
      title: "Cache warm-up",
    });
  });

  test("a Side Session title updates without changing the active tab", () => {
    const state = run(
      initialPanelState("new"),
      { id: "a", side: { sessionId: "side-1" }, type: "openSide" },
      { id: "b", type: "openView", view: "files" },
      { id: "a", title: "Cache warm-up", type: "setSideTitle" }
    );

    expect(state.activeId).toBe("b");
    expect(sideOf(state, "a")?.title).toBe("Cache warm-up");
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

    expect(state.tabs).toStrictEqual([{ id: "a", view: null }]);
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
    expect(filesOf(state, "b")).toBeUndefined();
    expect(state.tabs[1]?.view).toBe("terminal");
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
    expect(filesOf(state, "b")).toStrictEqual({
      rootName: null,
      target: null,
    });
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

  test("selecting a file from the tree clears the previous range", () => {
    const state = run(
      initialPanelState("new"),
      { id: "a", type: "openView", view: "files" },
      {
        id: "next",
        request: { endLine: 3, line: 1, path: "src/a.ts" },
        type: "openFile",
      },
      { id: "a", path: "src/b.ts", type: "selectFile" }
    );

    expect(filesOf(state, "a")?.target).toStrictEqual({ path: "src/b.ts" });
  });

  test("clearing the tree selection clears the target", () => {
    const state = run(
      initialPanelState("new"),
      { id: "a", type: "openView", view: "files" },
      { id: "a", path: "src/a.ts", type: "selectFile" },
      { id: "a", path: null, type: "selectFile" }
    );

    expect(filesOf(state, "a")?.target).toBeNull();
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

describe("deliverable requests", () => {
  test("a request opens the Outputs list tab with the request", () => {
    const request = { deliverableId: "dlv-1", revisionNumber: 1 };
    const state = panelReducer(initialPanelState("new"), {
      id: "list",
      request,
      type: "requestDeliverable",
    });

    expect(state.activeId).toBe("list");
    expect(state.tabs).toStrictEqual([
      {
        outputs: { request },
        id: "list",
        view: "outputs",
      },
    ]);
  });

  test("a new request replaces the highlight on the open Outputs tab", () => {
    const state = run(
      initialPanelState("new"),
      {
        id: "list",
        request: { deliverableId: "dlv-1", revisionNumber: 1 },
        type: "requestDeliverable",
      },
      { id: "detail", type: "openView", view: "files" },
      {
        id: "again",
        request: { deliverableId: "dlv-2" },
        type: "requestDeliverable",
      }
    );

    expect(idsOf(state)).toStrictEqual(["list", "detail"]);
    expect(state.activeId).toBe("list");
    expect(state.tabs[0]).toStrictEqual({
      outputs: { request: { deliverableId: "dlv-2" } },
      id: "list",
      view: "outputs",
    });
  });

  test("leaving the Outputs tab clears its unopened request", () => {
    const state = run(
      initialPanelState("new"),
      {
        id: "list",
        request: { deliverableId: "dlv-1" },
        type: "requestDeliverable",
      },
      { id: "detail", type: "openView", view: "files" },
      { id: "list", type: "select" }
    );

    expect(state.tabs[0]).toStrictEqual({
      outputs: {},
      id: "list",
      view: "outputs",
    });
  });

  test("a dismissed request no longer highlights a row", () => {
    const state = run(
      initialPanelState("new"),
      {
        id: "list",
        request: { deliverableId: "dlv-gone" },
        type: "requestDeliverable",
      },
      { id: "list", type: "clearDeliverableRequest" }
    );

    expect(state.tabs[0]).toStrictEqual({
      outputs: {},
      id: "list",
      view: "outputs",
    });
  });

  test("closing the panel discards every unopened request", () => {
    const state = run(
      initialPanelState("new"),
      {
        id: "list",
        request: { deliverableId: "dlv-1" },
        type: "requestDeliverable",
      },
      { type: "clearDeliverableRequests" }
    );

    expect(state.tabs[0]).toStrictEqual({
      outputs: {},
      id: "list",
      view: "outputs",
    });
  });
});
