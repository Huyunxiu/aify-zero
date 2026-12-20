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
  TAB_LABEL_KEYS,
} from "../src/blocks/session-panel/views";
import { stepViews } from "../src/blocks/steps/registry";
import { i18n } from "../src/i18n";

describe("Artifacts workbench registration", () => {
  test("registers artifacts view in SessionPanel pickable views and tab reducer", () => {
    const tab: PanelTab = {
      artifacts: {},
      id: "art-tab",
      view: "artifacts",
    };
    const state = panelReducer(initialPanelState("new"), {
      id: "t1",
      type: "showView",
      view: "artifacts",
    });

    expect(PICKABLE_VIEWS).toContain("artifacts");
    expect(TAB_LABEL_KEYS.artifacts).toBe("panel.tabs.artifacts");
    expect(describeTab(tab, i18n.t).label).toBe("Artifacts");
    expect(state.tabs.map((t) => t.view)).toStrictEqual(["artifacts"]);
  });

  test("registers Bot artifacts portfolio route and tool-present-artifact step view", () => {
    expect(BOT_SECTIONS.map((section) => section.key)).toContain("artifacts");
    expect(stepViews["tool-present-artifact"]).toBeTypeOf("function");
  });

  test("opens one top-level artifact detail tab per artifact beside the list tab", () => {
    let state = panelReducer(initialPanelState("new"), {
      id: "list",
      type: "showView",
      view: "artifacts",
    });
    const artifact = {
      artifactId: "art-1",
      kind: "html" as const,
      title: "Landing Page",
    };
    state = panelReducer(state, {
      artifact,
      id: "detail-a",
      type: "openArtifact",
    });
    state = panelReducer(state, {
      artifact: {
        artifactId: "art-2",
        kind: "markdown" as const,
        title: "Notes",
      },
      id: "detail-b",
      type: "openArtifact",
    });
    const opened = {
      active: state.activeId,
      tabs: state.tabs.map((tab) => [tab.id, tab.view]),
    };
    state = panelReducer(state, { id: "list", type: "select" });
    state = panelReducer(state, {
      artifact,
      id: "detail-dup",
      type: "openArtifact",
    });
    expect(opened).toStrictEqual({
      active: "detail-b",
      tabs: [
        ["list", "artifacts"],
        ["detail-a", "artifact"],
        ["detail-b", "artifact"],
      ],
    });
    expect({ active: state.activeId, count: state.tabs.length }).toStrictEqual({
      active: "detail-a",
      count: 3,
    });
  });

  test("reusing an artifact detail tab applies the newly requested revision pin", () => {
    let state = panelReducer(initialPanelState("new"), {
      artifact: {
        artifactId: "art-1",
        kind: "html" as const,
        title: "Landing Page",
      },
      id: "detail-a",
      type: "openArtifact",
    });
    state = panelReducer(state, {
      artifact: {
        artifactId: "art-1",
        kind: "html" as const,
        pinnedRevisionNumber: 1,
        title: "Landing Page",
      },
      id: "detail-b",
      type: "openArtifact",
    });
    const [pinned] = state.tabs;
    state = panelReducer(state, {
      artifact: {
        artifactId: "art-1",
        kind: "html" as const,
        title: "Landing Page",
      },
      id: "detail-c",
      type: "openArtifact",
    });
    const [latest] = state.tabs;
    expect({
      pinned:
        pinned?.view === "artifact"
          ? (pinned.artifact.pinnedRevisionNumber ?? null)
          : null,
      pinnedTabCount: state.tabs.length,
      latest:
        latest?.view === "artifact"
          ? (latest.artifact.pinnedRevisionNumber ?? null)
          : null,
    }).toStrictEqual({ pinned: 1, pinnedTabCount: 1, latest: null });
  });

  test("labels an artifact tab by title and clears its pinned version badge", () => {
    const artifact = {
      artifactId: "art-1",
      kind: "html" as const,
      pinnedRevisionNumber: 1,
      title: "Landing Page",
    };
    let state = panelReducer(initialPanelState("new"), {
      artifact,
      id: "detail-a",
      type: "openArtifact",
    });
    const [pinned] = state.tabs;
    const pinnedDescription = describeTab(pinned!, i18n.t);
    state = panelReducer(state, { id: "detail-a", type: "clearArtifactPin" });
    const [cleared] = state.tabs;
    const clearedDescription = describeTab(cleared!, i18n.t);
    expect({
      clearedLabel: clearedDescription.label,
      clearedPin:
        cleared?.view === "artifact"
          ? (cleared.artifact.pinnedRevisionNumber ?? null)
          : null,
      pinnedLabel: pinnedDescription.label,
      pinnedContent: renderToStaticMarkup(
        createElement(Fragment, null, pinnedDescription.content)
      ),
      pinnedIcon: renderToStaticMarkup(
        createElement(Fragment, null, pinnedDescription.icon)
      ),
    }).toStrictEqual({
      clearedLabel: "Landing Page",
      clearedPin: null,
      pinnedLabel: "Landing Page",
      pinnedContent: expect.stringContaining("v1"),
      pinnedIcon: expect.stringContaining("<svg"),
    });
  });
});
