// @vitest-environment happy-dom

import { act } from "react";
import * as React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { usePanelController } from "../src/blocks/session-panel/use-panel-controller";
import type { PanelController } from "../src/blocks/session-panel/use-panel-controller";
import type * as SelectionAddressModule from "../src/hooks/use-selection-address";

const address = vi.hoisted(() => ({
  sideClear: vi.fn<() => void>(),
  sideId: undefined as string | undefined,
  sideSelect: vi.fn<(id: string) => void>(),
  subagentClear: vi.fn<() => void>(),
  subagentId: undefined as string | undefined,
  subagentSelect: vi.fn<(id: string) => void>(),
}));

vi.mock(
  import("../src/hooks/use-selection-address"),
  async (importOriginal) => {
    const actual = await importOriginal();
    return {
      ...actual,
      useSideAddress: () => ({
        clear: address.sideClear,
        select: address.sideSelect,
        selectedSideSessionId: address.sideId,
      }),
      useSubagentAddress: () => ({
        clear: address.subagentClear,
        select: address.subagentSelect,
        selectedSubagentSessionId: address.subagentId,
      }),
    } as unknown as typeof SelectionAddressModule;
  }
);

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let current: PanelController | undefined;

function Harness({ sessionId }: { readonly sessionId: string | undefined }) {
  current = usePanelController(sessionId);
  return null;
}

function controller(): PanelController {
  if (current === undefined) {
    throw new Error("The harness did not render.");
  }

  return current;
}

function mount({ sessionId }: { readonly sessionId: string | undefined }) {
  const container = document.createElement("div");
  document.body.append(container);
  const root: Root = createRoot(container);

  const render = (nextSessionId = sessionId): PanelController => {
    act(() => {
      root.render(
        <React.StrictMode>
          <Harness sessionId={nextSessionId} />
        </React.StrictMode>
      );
    });
    return controller();
  };

  render();

  return {
    render,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe(usePanelController, () => {
  beforeEach(() => {
    address.sideId = undefined;
    address.subagentId = undefined;
    address.sideClear.mockClear();
    address.sideSelect.mockClear();
    address.subagentClear.mockClear();
    address.subagentSelect.mockClear();
    current = undefined;
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("mounts with the tabs the address names open", () => {
    address.sideId = "side-1";
    address.subagentId = "child-1";
    const mounted = mount({ sessionId: "sess-1" });
    const panel = mounted.render();

    expect(panel.open).toBeTruthy();
    expect(panel.initiallyOpen).toBeTruthy();
    expect(panel.selectedSubagentSessionId).toBe("child-1");
    expect(panel.state.tabs).toStrictEqual([
      { id: expect.any(String), side: { sessionId: "side-1" }, view: "side" },
      {
        id: expect.any(String),
        subagent: { sessionId: "child-1" },
        view: "subagent",
      },
    ]);
    expect(panel.state.activeId).toBe(panel.state.tabs[1]?.id);
    mounted.unmount();
  });

  test("a side command opens its tab and writes the address", () => {
    const mounted = mount({ sessionId: "sess-1" });
    let panel = mounted.render();

    act(() => {
      panel.openSide("side-1");
    });
    panel = controller();

    expect(address.sideSelect).toHaveBeenCalledWith("side-1");
    expect(panel.open).toBeTruthy();
    expect(panel.state.tabs.map((tab) => tab.view)).toStrictEqual(["side"]);

    // The router finishes the navigation and renders the new search value.
    address.sideId = "side-1";
    panel = mounted.render();

    expect(panel.state.tabs.map((tab) => tab.view)).toStrictEqual(["side"]);
    mounted.unmount();
  });

  test("an address changed after mount opens its tab; clearing keeps the tab", () => {
    const mounted = mount({ sessionId: "sess-1" });
    mounted.render();

    address.subagentId = "child-1";
    let panel = mounted.render();

    expect(panel.open).toBeTruthy();
    expect(panel.state.tabs.map((tab) => tab.view)).toStrictEqual(["subagent"]);
    expect(address.subagentSelect).not.toHaveBeenCalled();

    address.subagentId = undefined;
    panel = mounted.render();

    expect(panel.state.tabs.map((tab) => tab.view)).toStrictEqual(["subagent"]);
    expect(address.subagentClear).not.toHaveBeenCalled();
    mounted.unmount();
  });

  test("closing a tab clears only the address that names it", () => {
    address.sideId = "side-1";
    const mounted = mount({ sessionId: "sess-1" });
    let panel = mounted.render();

    act(() => {
      panel.closeTab(panel.state.tabs[0]!.id);
    });
    panel = controller();

    expect(address.sideClear).toHaveBeenCalledOnce();
    expect(panel.open).toBeFalsy();
    expect(panel.state.tabs.map((tab) => tab.view)).toStrictEqual([null]);

    // Another address keeps its tab and is not cleared by a different tab.
    mounted.unmount();
    address.sideId = "side-1";
    address.sideClear.mockClear();
    address.sideSelect.mockClear();
    const other = mount({ sessionId: "sess-1" });
    panel = other.render();

    act(() => {
      panel.openSide("side-2");
    });
    address.sideId = "side-2";
    panel = other.render();
    const firstSide = panel.state.tabs.find(
      (tab) => tab.view === "side" && tab.side.sessionId === "side-1"
    );

    act(() => {
      panel.closeTab(firstSide!.id);
    });
    panel = controller();

    expect(address.sideClear).not.toHaveBeenCalled();
    expect(
      panel.state.tabs.some(
        (tab) => tab.view === "side" && tab.side.sessionId === "side-2"
      )
    ).toBeTruthy();
    other.unmount();
  });

  test("dropTab closes a tab but keeps the panel open", () => {
    const mounted = mount({ sessionId: "sess-1" });
    let panel = mounted.render();

    act(() => {
      panel.openSide("side-1");
    });
    address.sideId = "side-1";
    panel = mounted.render();

    act(() => {
      panel.dropTab(panel.state.tabs[0]!.id);
    });
    panel = controller();

    expect(panel.open).toBeTruthy();
    expect(address.sideClear).toHaveBeenCalledOnce();
    expect(panel.state.tabs.map((tab) => tab.view)).toStrictEqual([null]);
    mounted.unmount();
  });

  test("a draft ignores file and deliverable commands", () => {
    const mounted = mount({ sessionId: undefined });
    let panel = mounted.render();
    expect(panel.open).toBeFalsy();

    act(() => {
      panel.openFile({ path: "notes.md" });
      panel.openDeliverable({ deliverableId: "dlv-1" });
    });
    panel = controller();

    expect(panel.open).toBeFalsy();
    expect(panel.state.tabs.map((tab) => tab.view)).toStrictEqual([null]);
    mounted.unmount();
  });

  test("a saved session opens its panel on a file or an output request", () => {
    const mounted = mount({ sessionId: "sess-1" });
    let panel = mounted.render();

    act(() => {
      panel.openFile({ path: "notes.md" });
    });
    panel = controller();

    expect(panel.open).toBeTruthy();
    expect(
      panel.state.tabs.map((tab) =>
        tab.view === "files" ? tab.files.target : undefined
      )
    ).toStrictEqual([{ path: "notes.md" }]);

    act(() => {
      panel.openDeliverable({ deliverableId: "dlv-1", revisionNumber: 1 });
    });
    panel = controller();

    expect(panel.state.activeId).toBe(
      panel.state.tabs.find((tab) => tab.view === "outputs")?.id
    );
    expect(
      panel.state.tabs.map((tab) =>
        tab.view === "outputs" ? tab.outputs.request : undefined
      )
    ).toStrictEqual([undefined, { deliverableId: "dlv-1", revisionNumber: 1 }]);
    mounted.unmount();
  });
});
