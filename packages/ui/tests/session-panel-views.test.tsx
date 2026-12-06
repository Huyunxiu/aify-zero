import type { SubagentDelegateBot } from "@workspace/agent-client";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import type { PanelTab } from "../src/blocks/session-panel/tabs";
import { describeTab } from "../src/blocks/session-panel/views";
import { i18n } from "../src/i18n";

const reviewer: SubagentDelegateBot = {
  id: "bot-reviewer",
  name: "Reviewer",
  avatarPath: null,
};

/** A subagent tab; the title is absent when the record cannot name the call. */
const subagentTab = (
  title?: string,
  delegateBot?: SubagentDelegateBot
): PanelTab => ({
  files: null,
  id: "agent",
  subagent: {
    sessionId: "child-1",
    ...(title === undefined ? {} : { title }),
    ...(delegateBot === undefined ? {} : { delegateBot }),
  },
  view: "subagent",
});

describe("a subagent tab", () => {
  test("is named after the call that started the subagent", () => {
    expect(describeTab(subagentTab("Explore the parser"), i18n.t).label).toBe(
      "Explore the parser"
    );
  });

  test("falls back to the name of its view when no record names it", () => {
    expect(describeTab(subagentTab(), i18n.t).label).toBe("Subagent");
  });

  test("draws an icon", () => {
    const { icon } = describeTab(subagentTab("Explore the parser"), i18n.t);

    expect(renderToStaticMarkup(createElement(Fragment, null, icon))).not.toBe(
      ""
    );
  });

  test("names the Delegated Bot that did the work before the call", () => {
    expect(
      describeTab(subagentTab("Explore the parser", reviewer), i18n.t).label
    ).toBe("Reviewer · Explore the parser");
  });

  test("is named after the Delegated Bot alone when no record names the call", () => {
    expect(describeTab(subagentTab(undefined, reviewer), i18n.t).label).toBe(
      "Reviewer"
    );
  });
});
