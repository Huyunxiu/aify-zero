import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

/**
 * A menu draws one surface, and the class string of its popup is the only authority for
 * that surface: `menuColor` in `components.json` is not. The shadcn CLI writes the
 * treatment into the class string when it writes the file, and it never rewrites a file
 * that is already there. So a menu that loses the treatment must fail here, and not in a
 * screenshot that nobody takes.
 */

const source = (file: string): string =>
  readFileSync(new URL(`../src/components/${file}`, import.meta.url), "utf-8");

/** The class string that the popup with this slot draws with. */
const popupClasses = (file: string, slot: string): string => {
  const match = new RegExp(
    `data-slot="${slot}"[\\s\\S]{0,160}?className=\\{cn\\(\\s*"([^"]+)"`
  ).exec(source(file));
  if (match?.[1] === undefined) {
    throw new Error(`no popup class for ${slot} in ${file}`);
  }
  return match[1];
};

const SURFACES = [
  { file: "dropdown-menu.tsx", slot: "dropdown-menu-content" },
  { file: "select.tsx", slot: "select-content" },
  { file: "combobox.tsx", slot: "combobox-content" },
] as const;

describe("a menu surface", () => {
  test.each(SURFACES)(
    "$file $slot shows the page through",
    ({ file, slot }) => {
      const classes = popupClasses(file, slot);
      // An alpha below 1 on the popover role, so the page reaches the reader.
      expect(classes).toMatch(/(?:^|\s)bg-popover\/\d+/);
      // A blur on what shows through, so the page stays unreadable.
      expect(classes).toMatch(/(?:^|\s)backdrop-blur-/);
    }
  );
});

describe("components.json", () => {
  test("every config that writes a menu asks for the same menuColor", () => {
    // Three configs write into packages/ui/src/components, so they must agree: one of
    // them is what the next `shadcn add` reads.
    for (const path of [
      "../components.json",
      "../../../apps/web/components.json",
      "../../../apps/desktop/components.json",
    ]) {
      const config = JSON.parse(
        readFileSync(new URL(path, import.meta.url), "utf-8")
      ) as { menuColor?: string };
      expect({ menuColor: config.menuColor, path }).toStrictEqual({
        menuColor: "default-translucent",
        path,
      });
    }
  });
});
