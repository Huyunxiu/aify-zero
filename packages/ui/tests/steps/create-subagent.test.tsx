import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import type { SurfacedSubagentCardProps } from "../../src/blocks/steps/create-subagent";
import { SurfacedSubagentCard } from "../../src/blocks/steps/create-subagent";
import "../../src/i18n";
import { delegatedBot } from "../support/delegated-bot";
import { renderWithOpener } from "../support/subagent-opener";

type CardProps = Pick<
  SurfacedSubagentCardProps,
  "delegateBot" | "subagentType"
>;

const cardOf = (props: CardProps) =>
  renderWithOpener(
    <SurfacedSubagentCard
      status="done"
      subagentSessionId="child-1"
      title="Ask the specialist"
      {...props}
    />
  );

describe("a surfaced subagent card", () => {
  test("fails without an opener", () => {
    expect(() =>
      renderToStaticMarkup(
        <SurfacedSubagentCard
          status="done"
          subagentSessionId="child-1"
          title="Ask the specialist"
        />
      )
    ).toThrow("SubagentOpenerProvider");
  });

  test("names the Delegated Bot", () => {
    const markup = cardOf({ delegateBot: delegatedBot });

    expect(markup).toContain(">Reviewer<");
    expect(markup).toContain('aria-label="Reviewer"');
  });

  test("names the built-in type when no Delegated Bot ran", () => {
    const markup = cardOf({ subagentType: "explore" });

    expect(markup).toContain(">explore<");
  });
});
