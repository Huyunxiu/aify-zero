import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

const readUiFile = (relativePath: string): string =>
  readFileSync(new URL(`../src/${relativePath}`, import.meta.url), "utf-8");

const globals = readUiFile("styles/globals.css");
const transparency = readUiFile("theme/transparency.css");

function closesOnlyAtEnd(css: string): boolean {
  const source = css.trim();
  let depth = 0;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0 && index < source.length - 1) {
        return false;
      }
    }
  }
  return depth === 0;
}

describe("transparency CSS contract", () => {
  test("is imported by globals.css", () => {
    expect(globals).toContain('@import "../theme/transparency.css";');
  });

  test("keeps every rule inside the reduced-transparency guard", () => {
    const source = transparency.trim();
    expect(
      source.startsWith("@media not (prefers-reduced-transparency: reduce) {")
    ).toBeTruthy();
    expect(source).toContain(":root[data-transparency] {");
    expect(closesOnlyAtEnd(source)).toBeTruthy();
  });

  test("pairs every backdrop-filter with the webkit prefix", () => {
    const lines = transparency.split("\n");
    const violations: string[] = [];
    for (const [index, line] of lines.entries()) {
      const match = /^\s*backdrop-filter:\s*(.+);\s*$/u.exec(line);
      if (!match) {
        continue;
      }
      const previous = lines
        .slice(0, index)
        .toReversed()
        .find((candidate) => candidate.trim() !== "");
      if (previous?.trim() !== `-webkit-backdrop-filter: ${match[1]};`) {
        violations.push(`${index + 1}: ${line.trim()}`);
      }
    }
    expect(violations).toStrictEqual([]);
  });

  test("uses Theme Tokens instead of literal colors", () => {
    const literals =
      transparency.match(
        /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lch|lab)\(/giu
      ) ?? [];
    expect(literals).toStrictEqual([]);
    expect(transparency).toContain("var(--aify-");
  });
});
