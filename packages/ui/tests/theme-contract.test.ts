import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import { RAMP_STEPS } from "../src/theme/ramp";
import { COLOR_TOKEN_NAMES, SHADOW_NAMES } from "../src/theme/recipe";

/**
 * The stylesheet generated from the palette is the only authority for colour values.
 * Installing a shadcn component adds markup that reads these token names, so a name
 * that disappears breaks the component silently — in whichever view nobody opened
 * after the change.
 */

const read = (file: string): string =>
  readFileSync(new URL(`../src/styles/${file}`, import.meta.url), "utf-8");

const generated = read("theme.generated.css");
const globals = read("globals.css");

/** The declarations of one selector, as `name -> value`. */
const declarationsOf = (css: string, selector: string): Map<string, string> => {
  const start = css.indexOf(`${selector} {`);
  expect(start, `${selector} must exist`).toBeGreaterThanOrEqual(0);
  let depth = 0;
  let end = start;
  for (let index = start; index < css.length; index += 1) {
    if (css[index] === "{") {
      depth += 1;
    } else if (css[index] === "}") {
      depth -= 1;
      if (depth === 0) {
        end = index;
        break;
      }
    }
  }
  const body = css.slice(css.indexOf("{", start) + 1, end);
  const declarations = new Map<string, string>();
  for (const chunk of body.split(";")) {
    const trimmed = chunk.trim();
    if (!trimmed.startsWith("--")) {
      continue;
    }
    const colon = trimmed.indexOf(":");
    declarations.set(
      trimmed.slice(2, colon).trim(),
      trimmed.slice(colon + 1).trim()
    );
  }
  return declarations;
};

describe("the generated stylesheet", () => {
  const light = declarationsOf(generated, ":root");
  const dark = declarationsOf(generated, ".dark");

  test("declares every colour token in both modes", () => {
    for (const token of COLOR_TOKEN_NAMES) {
      expect(light.has(token), `:root is missing --${token}`).toBeTruthy();
      expect(dark.has(token), `.dark is missing --${token}`).toBeTruthy();
    }
  });

  test("declares every ramp step in both modes", () => {
    for (const step of RAMP_STEPS) {
      expect(
        light.has(`neutral-${step}`),
        `:root is missing --neutral-${step}`
      ).toBeTruthy();
      expect(
        dark.has(`neutral-${step}`),
        `.dark is missing --neutral-${step}`
      ).toBeTruthy();
    }
  });

  test("declares an elevation for every shadow name in both modes", () => {
    for (const name of SHADOW_NAMES) {
      expect(
        light.has(`elevation-${name}`),
        `:root is missing --elevation-${name}`
      ).toBeTruthy();
      expect(
        dark.has(`elevation-${name}`),
        `.dark is missing --elevation-${name}`
      ).toBeTruthy();
    }
  });

  test("holds resolved colours, not a recipe to run at runtime", () => {
    expect(generated).not.toContain("color-mix(");
  });

  test("differs between modes, so dark is not light with another name", () => {
    expect(light.get("background")).not.toBe(dark.get("background"));
    expect(light.get("elevation-lg")).not.toBe(dark.get("elevation-lg"));
  });
});

describe("the stylesheet", () => {
  test("does not declare a colour the generated file owns", () => {
    const root = declarationsOf(globals, ":root");
    for (const token of COLOR_TOKEN_NAMES) {
      expect(
        root.has(token),
        `globals.css still declares --${token}`
      ).toBeFalsy();
    }
    for (const step of RAMP_STEPS) {
      expect(
        root.has(`neutral-${step}`),
        `globals.css still declares --neutral-${step}`
      ).toBeFalsy();
    }
  });

  test("keeps every shadow name shadcn components ask for", () => {
    for (const name of SHADOW_NAMES) {
      expect(globals, `globals.css lost --shadow-${name}`).toContain(
        `--shadow-${name}: var(--elevation-${name});`
      );
    }
  });

  test("imports the generated file", () => {
    expect(globals).toContain('@import "./theme.generated.css";');
  });

  test("keeps the radius outside the generated block", () => {
    expect(declarationsOf(globals, ":root").has("radius")).toBeTruthy();
  });
});
