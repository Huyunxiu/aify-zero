import type { BackgroundSubagentItem } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { SubagentRow } from "../src/blocks/background-activity/activity-dock";
import "../src/i18n";
import { rowControls, subagentItem } from "./support/activity-row";
import { delegatedBot } from "./support/delegated-bot";

/**
 * A row on its own.
 *
 * The row takes its selection callback as a prop and reads no router, so this
 * render needs no mock: a router read would fail here instead of passing
 * behind a mock.
 */
const rowOf = (item: BackgroundSubagentItem) =>
  renderToStaticMarkup(
    <SubagentRow
      controls={rowControls}
      item={item}
      onOpened={() => {}}
      onSelect={() => {}}
    />
  );

describe("a dock subagent row", () => {
  test("names the Delegated Bot instead of the built-in type", () => {
    const markup = rowOf(
      subagentItem({
        status: "running",
        delegateBot: delegatedBot,
      })
    );

    expect(markup).toContain(">Reviewer<");
    expect(markup).toContain('aria-label="Reviewer"');
    expect(markup).not.toContain(">explore<");
  });

  test("names the built-in type when no Delegated Bot ran", () => {
    const markup = rowOf(subagentItem({ status: "running" }));

    expect(markup).toContain(">explore<");
  });
});
