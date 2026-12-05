import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import {
  draculaTheme,
  paletteClass,
  SHIPPING_PALETTE,
  supportedModesOf,
  TERMINAL_COLOR_INDICES,
  THEMES,
} from "../src/theme";
import { RAMP_STEPS } from "../src/theme/ramp";
import { COLOR_TOKEN_NAMES, SHADOW_NAMES } from "../src/theme/recipe";
import { renderThemeFile, renderThemeSheet } from "../src/theme/sheet";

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

  test("declares all 16 terminal colors in both modes", () => {
    for (const index of TERMINAL_COLOR_INDICES) {
      expect(
        light.has(`terminal-${index}`),
        `:root is missing --terminal-${index}`
      ).toBeTruthy();
      expect(
        dark.has(`terminal-${index}`),
        `.dark is missing --terminal-${index}`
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

const normalize = (css: string): string => css.replaceAll(/\s+/g, "");

describe("the theme mapping", () => {
  /**
   * A token the recipe emits but `globals.css` does not map is a utility that does not
   * exist: Tailwind compiles `bg-<token>` to `var(--<token>)` only when `@theme inline`
   * declares `--color-<token>`. Nothing warns -- the class renders as nothing at all,
   * which is how `bg-selected` survived for months.
   */
  test("maps every colour token the recipe declares", () => {
    for (const token of COLOR_TOKEN_NAMES) {
      expect(globals, `globals.css has no --color-${token}`).toContain(
        `--color-${token}: var(--${token});`
      );
    }
  });

  test("maps every ramp step the stylesheet declares", () => {
    for (const step of RAMP_STEPS) {
      expect(globals, `globals.css has no --color-neutral-${step}`).toContain(
        `--color-neutral-${step}: var(--neutral-${step});`
      );
    }
  });
});

describe("the file the build writes", () => {
  test("is what the renderer produces, so the committed file cannot drift", () => {
    expect(normalize(generated)).toBe(
      normalize(renderThemeFile(THEMES, SHIPPING_PALETTE))
    );
  });

  test("gives every theme the registry names a block per supported mode", () => {
    for (const [name, spec] of Object.entries(THEMES)) {
      const className = paletteClass(name as keyof typeof THEMES);
      for (const mode of supportedModesOf(spec)) {
        const scope =
          className === null
            ? mode === "light"
              ? ":root"
              : ".dark"
            : mode === "light"
              ? `.${className}`
              : `.${className}.dark`;
        expect(generated, `${name} ${mode} has no ${scope} block`).toContain(
          `${scope} {`
        );
      }
    }
  });

  test("omits light block for dark-only palettes", () => {
    expect(generated).not.toContain(".palette-dracula {");
    expect(generated).toContain(".palette-dracula.dark {");
    expect(supportedModesOf(draculaTheme)).toStrictEqual(["dark"]);
  });

  test("keeps the shipping theme first, so a scoped theme can win the tie", () => {
    // `.palette-x` and `:root` have the same specificity; only source order decides which
    // one paints, so any scoped block has to come after the shipping block.
    const shipping = THEMES[SHIPPING_PALETTE];
    const rendered = renderThemeFile<string>(
      { [SHIPPING_PALETTE]: shipping, scoped: shipping },
      SHIPPING_PALETTE
    );
    expect(rendered.indexOf(".palette-scoped {")).toBeGreaterThan(
      rendered.indexOf(":root {")
    );
  });

  test("scopes a themed palette with a dark rule on the same element", () => {
    const sheet = renderThemeSheet(THEMES[SHIPPING_PALETTE], {
      selector: ".palette-scoped",
    });
    expect(sheet).toContain(".palette-scoped {");
    // Both rules land on the same element, so the dark one wins on specificity alone.
    expect(sheet).toContain(".palette-scoped.dark {");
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
