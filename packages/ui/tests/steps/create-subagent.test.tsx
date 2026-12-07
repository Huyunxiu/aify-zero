import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import type { SurfacedSubagentCardProps } from "../../src/blocks/steps/create-subagent";
import { SurfacedSubagentCard } from "../../src/blocks/steps/create-subagent";
import "../../src/i18n";
import { delegatedBot } from "../support/delegated-bot";

vi.mock(import("../../src/hooks/use-subagent-address"), () => ({
  useSubagentAddress: () => ({
    selectedSubagentSessionId: undefined,
    select: () => {},
    clear: () => {},
  }),
}));

type CardProps = Pick<
  SurfacedSubagentCardProps,
  "delegateBot" | "subagentType"
>;

const cardOf = (props: CardProps) =>
  renderToStaticMarkup(
    <SurfacedSubagentCard
      status="done"
      subagentSessionId="child-1"
      title="Ask the specialist"
      {...props}
    />
  );

describe("a surfaced subagent card", () => {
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
