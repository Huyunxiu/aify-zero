import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { NewSessionRow } from "../src/blocks/new-session-row";
import "../src/i18n";

function render(shortcutAvailable: boolean): string {
  return renderToStaticMarkup(
    <NewSessionRow onCreate={() => {}} shortcutAvailable={shortcutAvailable} />
  );
}

describe("new session row", () => {
  test("an environment with the shortcut shows the keycap and its aria value", () => {
    const html = render(true);

    expect(html).toContain("<kbd");
    expect(html).toContain('aria-keyshortcuts="');
  });

  test("an environment without the shortcut still shows the action", () => {
    const html = render(false);

    expect(html).toContain("New Session");
    expect(html).not.toContain("<kbd");
    expect(html).not.toContain("aria-keyshortcuts");
  });
});
