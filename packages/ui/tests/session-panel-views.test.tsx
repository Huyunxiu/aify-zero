import type { SubagentDelegateBot } from "@workspace/agent-client";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import type { PanelTab } from "../src/blocks/session-panel/tabs";
import { describeTab, PICKABLE_VIEWS } from "../src/blocks/session-panel/views";
import { i18n } from "../src/i18n";
import { delegatedBot } from "./support/delegated-bot";

/** A subagent tab; its name and face come from the parent record. */
const subagentTab = (): PanelTab => ({
  id: "agent",
  subagent: { sessionId: "child-1" },
  view: "subagent",
});

/** A Side Session tab; the title is absent until a list or a creation names it. */
const sideTab = (title?: string): PanelTab => ({
  id: "side",
  side: {
    sessionId: "side-1",
    ...(title === undefined ? {} : { title }),
  },
  view: "side",
});

describe("a Side Session tab", () => {
  test("is named after the Side Session when a list names it", () => {
    expect(describeTab(sideTab("Cache warm-up"), i18n.t).label).toBe(
      "Cache warm-up"
    );
  });

  test("falls back to the name of its view", () => {
    expect(describeTab(sideTab(), i18n.t).label).toBe("Side session");
  });

  test("is offered by the new-tab page", () => {
    expect(PICKABLE_VIEWS).toContain("side");
  });
});

describe("a subagent tab", () => {
  test("is named after the call that started the subagent", () => {
    expect(
      describeTab(subagentTab(), i18n.t, { title: "Explore the parser" }).label
    ).toBe("Explore the parser");
  });

  test("falls back to the name of its view when no record names it", () => {
    expect(describeTab(subagentTab(), i18n.t).label).toBe("Subagent");
    expect(describeTab(subagentTab(), i18n.t, {}).label).toBe("Subagent");
  });

  test("draws an icon", () => {
    const { icon } = describeTab(subagentTab(), i18n.t, {
      title: "Explore the parser",
    });

    expect(renderToStaticMarkup(createElement(Fragment, null, icon))).not.toBe(
      ""
    );
  });

  test("puts the Delegated Bot's name before the call", () => {
    const identity: {
      delegateBot: SubagentDelegateBot;
      title: string;
    } = { delegateBot: delegatedBot, title: "Explore the parser" };

    expect(describeTab(subagentTab(), i18n.t, identity).label).toBe(
      "Reviewer · Explore the parser"
    );
  });

  test("is named after the Delegated Bot when no record names the call", () => {
    expect(
      describeTab(subagentTab(), i18n.t, { delegateBot: delegatedBot }).label
    ).toBe("Reviewer");
  });
});
