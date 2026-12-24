import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { WaitReviewBadge } from "../src/blocks/automations/automation-wait-review";
import "../src/i18n";

describe(WaitReviewBadge, () => {
  test("renders the awaiting review badge only when the count is above zero", () => {
    const waitedHtml = renderToStaticMarkup(<WaitReviewBadge count={2} />);
    const noneHtml = renderToStaticMarkup(<WaitReviewBadge count={0} />);

    expect(waitedHtml).toContain("2 awaiting review");
    expect(noneHtml).toBe("");
  });
});
