import type { BackgroundSubagentItem } from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import { SubagentActivityRow } from "../src/blocks/background-activity/activity-rows";
import "../src/i18n";
import { rowControls, subagentItem } from "./support/activity-row";
import { delegatedBot } from "./support/delegated-bot";
import { renderWithOpener } from "./support/subagent-opener";

const rowOf = (item: BackgroundSubagentItem) =>
  renderWithOpener(<SubagentActivityRow controls={rowControls} item={item} />);

describe("a subagent row", () => {
  test("names the Delegated Bot instead of the built-in type", () => {
    const markup = rowOf(
      subagentItem({
        delegateBot: delegatedBot,
      })
    );

    expect(markup).toContain(">Reviewer<");
    expect(markup).toContain('aria-label="Reviewer"');
    expect(markup).not.toContain(">explore<");
  });

  test("names the built-in type when no Delegated Bot ran", () => {
    const markup = rowOf(subagentItem());

    expect(markup).toContain(">explore<");
  });
});
