import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { NewSessionRow } from "../src/blocks/new-session-row";
import "../src/i18n";

function render(shortcutAvailable: boolean, isActive = false): string {
  return renderToStaticMarkup(
    <NewSessionRow
      isActive={isActive}
      onCreate={() => {}}
      shortcutAvailable={shortcutAvailable}
    />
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

  test("the new session screen marks the row active without a fill", () => {
    const html = render(true, true);

    expect(html).toContain("data-active");
    expect(html).not.toContain("data-active:bg-sidebar-accent");
  });

  test("another screen leaves the row inactive", () => {
    expect(render(true)).not.toContain("data-active");
  });
});
