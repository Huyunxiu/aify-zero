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
      files: null,
      id: "art-tab",
      side: null,
      subagent: null,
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
});
