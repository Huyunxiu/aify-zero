import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { BOT_SECTIONS } from "../src/blocks/bots/bot-sections";
import {
  initialPanelState,
  panelReducer,
} from "../src/blocks/session-panel/tabs";
import type { PanelTab } from "../src/blocks/session-panel/tabs";
import {
  describeTab,
  PICKABLE_VIEWS,
  resolvePluginTabIcon,
  TAB_LABEL_KEYS,
} from "../src/blocks/session-panel/views";
import { stepViews } from "../src/blocks/steps/registry";
import { i18n } from "../src/i18n";

describe("Outputs workbench registration", () => {
  test("registers outputs view in SessionPanel pickable views even without @aify/artifacts", () => {
    const tab: PanelTab = {
      outputs: {},
      id: "out-tab",
      view: "outputs",
    };
    const state = panelReducer(initialPanelState("new"), {
      id: "t1",
      type: "showView",
      view: "outputs",
    });

    expect(PICKABLE_VIEWS).toContain("outputs");
    expect(TAB_LABEL_KEYS.outputs).toBe("panel.tabs.outputs");
    expect(describeTab(tab, i18n.t).label).toBe("Outputs");
    expect(state.tabs.map((t) => t.view)).toStrictEqual(["outputs"]);
  });

  test("removes legacy hardcoded Bot artifacts section and registers tool-present-deliverable step", () => {
    expect(BOT_SECTIONS.map((section) => section.key)).not.toContain(
      "artifacts"
    );
    expect(stepViews["tool-present-deliverable"]).toBeTypeOf("function");
    expect(renderToStaticMarkup(resolvePluginTabIcon("layers"))).toContain(
      "<svg"
    );
  });

  test("opens one top-level deliverable detail tab per output beside the Outputs list tab", () => {
    let state = panelReducer(initialPanelState("new"), {
      id: "list",
      type: "showView",
      view: "outputs",
    });
    const deliverable = {
      deliverableId: "dlv-1",
      kind: "document" as const,
      title: "Q4 Report",
    };
    state = panelReducer(state, {
      deliverable,
      id: "detail-a",
      type: "openDeliverable",
    });
    state = panelReducer(state, {
      deliverable: {
        deliverableId: "dlv-2",
        kind: "spreadsheet" as const,
        title: "Metrics",
      },
      id: "detail-b",
      type: "openDeliverable",
    });
    const opened = {
      active: state.activeId,
      tabs: state.tabs.map((tab) => [tab.id, tab.view]),
    };
    state = panelReducer(state, { id: "list", type: "select" });
    state = panelReducer(state, {
      deliverable,
      id: "detail-dup",
      type: "openDeliverable",
    });
    expect(opened).toStrictEqual({
      active: "detail-b",
      tabs: [
        ["list", "outputs"],
        ["detail-a", "deliverable"],
        ["detail-b", "deliverable"],
      ],
    });
    expect({ active: state.activeId, count: state.tabs.length }).toStrictEqual({
      active: "detail-a",
      count: 3,
    });
  });

  test("labels a deliverable tab by title and clears its pinned version badge", () => {
    const deliverable = {
      deliverableId: "dlv-1",
      kind: "document" as const,
      pinnedRevisionNumber: 1,
      title: "Q4 Report",
    };
    let state = panelReducer(initialPanelState("new"), {
      deliverable,
      id: "detail-a",
      type: "openDeliverable",
    });
    const [pinned] = state.tabs;
    const pinnedDescription = describeTab(pinned!, i18n.t);
    state = panelReducer(state, {
      id: "detail-a",
      type: "clearDeliverablePin",
    });
    const [cleared] = state.tabs;
    const clearedDescription = describeTab(cleared!, i18n.t);
    expect({
      clearedLabel: clearedDescription.label,
      clearedPin:
        cleared?.view === "deliverable"
          ? (cleared.deliverable.pinnedRevisionNumber ?? null)
          : null,
      pinnedLabel: pinnedDescription.label,
      pinnedContent: renderToStaticMarkup(
        createElement(Fragment, null, pinnedDescription.content)
      ),
      pinnedIcon: renderToStaticMarkup(
        createElement(Fragment, null, pinnedDescription.icon)
      ),
    }).toStrictEqual({
      clearedLabel: "Q4 Report",
      clearedPin: null,
      pinnedLabel: "Q4 Report",
      pinnedContent: expect.stringContaining("v1"),
      pinnedIcon: expect.stringContaining("<svg"),
    });
  });
});
