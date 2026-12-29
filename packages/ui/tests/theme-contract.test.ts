import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import {
  COLOR_TOKEN_MAP,
  DEFAULT_THEME_ID,
  REQUIRED_THEME_TOKENS,
  SHADCN_TOKEN_BRIDGE,
  SHADOW_TOKENS,
  THEMES,
  themeModes,
  UI_PARTS,
} from "../src/theme";

const readUiFile = (relativePath: string): string =>
  readFileSync(new URL(`../src/${relativePath}`, import.meta.url), "utf-8");

const globals = readUiFile("styles/globals.css");
const surfaces = readUiFile("theme/surfaces.css");

/** Extract `--name: value` declarations from the block matching `selector`. */
function declarationsOf(css: string, selector: string): Map<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{`, "u").exec(css);
  expect(match, `${selector} must exist`).not.toBeNull();
  const start = match?.index ?? 0;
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
}

/** Read a declared token, naming it when a theme omits it. */
function requireToken(
  declarations: Map<string, string>,
  token: string
): string {
  const value = declarations.get(token);
  if (value === undefined) {
    throw new Error(`Theme does not declare --${token}`);
  }
  return value;
}

/** Convert an sRGB channel in `[0, 1]` to linear luminance space. */
function srgbToLinear(channel: number): number {
  const clamped = Math.min(1, Math.max(0, channel));
  return clamped <= 0.040_45
    ? clamped / 12.92
    : ((clamped + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(r: number, g: number, b: number): number {
  return (
    0.2126 * srgbToLinear(r) +
    0.7152 * srgbToLinear(g) +
    0.0722 * srgbToLinear(b)
  );
}

/** Parse `#rrggbb` or `oklch(L C H)` into relative luminance. */
function luminanceOf(cssColor: string): number {
  const hex = /^#([0-9a-f]{6})$/iu.exec(cssColor.trim());
  if (hex?.[1]) {
    const value = Number.parseInt(hex[1], 16);
    const r = ((value >> 16) & 255) / 255;
    const g = ((value >> 8) & 255) / 255;
    const b = (value & 255) / 255;
    return relativeLuminance(r, g, b);
  }

  const oklch = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/iu.exec(
    cssColor.trim()
  );
  if (oklch?.[1] && oklch[2] && oklch[3]) {
    const L = Number(oklch[1]);
    const C = Number(oklch[2]);
    const H = (Number(oklch[3]) * Math.PI) / 180;
    const a = C * Math.cos(H);
    const b = C * Math.sin(H);

    const l_ = L + 0.396_337_777_4 * a + 0.215_803_757_3 * b;
    const m_ = L - 0.105_561_345_8 * a - 0.063_854_172_8 * b;
    const s_ = L - 0.089_484_177_5 * a - 1.291_485_548 * b;

    const l = l_ ** 3;
    const m = m_ ** 3;
    const s = s_ ** 3;

    const r = 4.076_741_662_1 * l - 3.307_711_591_3 * m + 0.230_969_929_2 * s;
    const g = -1.268_438_004_6 * l + 2.609_757_401_1 * m - 0.341_319_396_5 * s;
    const blue = -0.004_196_086_3 * l - 0.703_418_614_7 * m + 1.707_614_701 * s;

    return (
      0.2126 * Math.min(1, Math.max(0, r)) +
      0.7152 * Math.min(1, Math.max(0, g)) +
      0.0722 * Math.min(1, Math.max(0, blue))
    );
  }

  throw new Error(`Unsupported solid color format in test: ${cssColor}`);
}

function contrastRatio(a: string, b: string): number {
  const lumA = luminanceOf(a);
  const lumB = luminanceOf(b);
  const bright = Math.max(lumA, lumB);
  const dark = Math.min(lumA, lumB);
  return (bright + 0.05) / (dark + 0.05);
}

const THEME_MODE_CASES = Object.entries(THEMES).flatMap(([id, meta]) => {
  const modes = themeModes(id as keyof typeof THEMES);
  return modes.map((mode) => {
    let selector: string;
    if (id === DEFAULT_THEME_ID) {
      selector =
        mode === "light"
          ? `:root,\n[data-theme="${DEFAULT_THEME_ID}"]`
          : `:root.dark,\n[data-theme="${DEFAULT_THEME_ID}"].dark`;
    } else if (modes.length > 1 && mode === "dark") {
      selector = `:root[data-theme="${id}"].dark,\n[data-theme="${id}"].dark`;
    } else {
      selector = `:root[data-theme="${id}"],\n[data-theme="${id}"]`;
    }
    return { cssFile: meta.cssFile, id, mode, selector };
  });
});

const FAUX_BORDER_SHADOW_LAYER =
  /(?:^|,)\s*(?:inset\s+)?0(?:px)?\s+0(?:px)?\s+0(?:px)?\s+(?![+-]?0(?:\.0+)?(?:[a-z%]+)?(?:\s|$|,))\S+/u;

describe("theme token contract", () => {
  test("detects integer, fractional, and token faux-border shadow rings", () => {
    const fauxRings = [
      "0 0 0 1px rgb(0 0 0 / 0.08)",
      "0 0 0 0.5px rgb(0 0 0 / 0.08)",
      "0 0 0 var(--hairline) rgb(0 0 0 / 0.08)",
      "0 1px 2px 0 rgb(0 0 0 / 0.2), 0 0 0 0.5px rgb(0 0 0 / 0.1)",
    ];
    const dropShadows = [
      "0 1px 2px -0.5px rgb(0 0 0 / 0.05)",
      "0 1px 2px 0 rgb(0 0 0 / 0.28)",
    ];

    for (const sample of fauxRings) {
      expect(sample).toMatch(FAUX_BORDER_SHADOW_LAYER);
    }
    for (const sample of dropShadows) {
      expect(sample).not.toMatch(FAUX_BORDER_SHADOW_LAYER);
    }
  });
  describe.each(THEME_MODE_CASES)(
    "$id ($mode)",
    ({ cssFile, mode, selector }) => {
      const css = readUiFile(`theme/themes/${cssFile}`);
      const declarations = declarationsOf(css, selector);

      test("declares every required --aify-* Theme Token", () => {
        for (const token of REQUIRED_THEME_TOKENS) {
          expect(
            declarations.has(token),
            `${cssFile} (${mode}) is missing --${token}`
          ).toBeTruthy();
        }
      });

      test("keeps elevation shadows free of faux 0 0 0 <width> border rings", () => {
        for (const shadow of SHADOW_TOKENS) {
          const value = requireToken(declarations, `aify-${shadow}`);
          expect(
            value,
            `${cssFile} (${mode}) --aify-${shadow} must define a drop shadow`
          ).not.toBe("none");
          expect(
            value,
            `${cssFile} (${mode}) --aify-${shadow} must not include a faux border ring`
          ).not.toMatch(FAUX_BORDER_SHADOW_LAYER);
        }
      });

      // The retired audit checked a fixed surface ladder. These are the
      // universal reading floors that every theme must still pass.
      test("meets basic reading contrast floors", () => {
        const page = requireToken(declarations, "aify-bg-page");
        const textPrimary = requireToken(declarations, "aify-text-primary");
        const textMuted = requireToken(declarations, "aify-text-muted");
        const brand = requireToken(declarations, "aify-brand");
        const textOnBrand = requireToken(declarations, "aify-text-on-brand");

        expect(contrastRatio(textPrimary, page)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(textMuted, page)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(textOnBrand, brand)).toBeGreaterThanOrEqual(3);
      });
    }
  );
});

describe("globals.css Tailwind and shadcn bridge", () => {
  test("keeps @layer ui-sdk; as the first statement", () => {
    expect(globals.trimStart().startsWith("@layer ui-sdk;")).toBeTruthy();
  });

  test("imports every shipped theme CSS file and surfaces.css", () => {
    for (const meta of Object.values(THEMES)) {
      expect(globals).toContain(`@import "../theme/themes/${meta.cssFile}";`);
    }
    expect(globals).toContain('@import "../theme/surfaces.css";');
    expect(globals).not.toContain("theme.generated.css");
    expect(globals).not.toContain("--color-neutral-");
  });

  test("bridges every --aify-* token to shadcn variables and Tailwind utilities", () => {
    const bridge = declarationsOf(globals, ":root,\n[data-theme]");
    const inlineTheme = declarationsOf(globals, "@theme inline");
    for (const [shadcnVar, aifyVar] of SHADCN_TOKEN_BRIDGE) {
      expect(
        bridge.get(shadcnVar),
        `globals.css missing bridge for --${shadcnVar}`
      ).toBe(`var(--${aifyVar})`);
    }
    expect(bridge.get("spacing")).toBe("calc(0.25rem * var(--aify-density))");
    for (const [shadcnVar] of COLOR_TOKEN_MAP) {
      expect(
        inlineTheme.get(`color-${shadcnVar}`),
        `globals.css @theme inline missing --color-${shadcnVar}`
      ).toBe(`var(--${shadcnVar})`);
    }
    expect(globals).not.toMatch(/^@theme\s*\{/mu);
    for (const shadow of SHADOW_TOKENS) {
      expect(
        inlineTheme.get(shadow),
        `globals.css @theme inline missing --${shadow}`
      ).toBe(`var(--aify-${shadow})`);
    }
  });

  test("exposes layered surface rules for optical UI Parts excluding system", () => {
    expect(surfaces).toContain("@layer components");
    expect(surfaces).not.toContain("box-shadow");
    for (const part of [
      "popover",
      "dialog-backdrop",
      "menu",
      "setting-group",
      "code-block",
    ] as const) {
      expect(UI_PARTS).toContain(part);
      expect(surfaces).toContain(
        `[data-theme]:not([data-theme="${DEFAULT_THEME_ID}"]) [data-part="${part}"]`
      );
    }
  });

  test("keeps a dialog from blurring an inner surface again", () => {
    expect(surfaces).toContain(
      '[data-theme] [data-part="dialog"] [data-part="code-block"]'
    );
  });
});

const UI_SOURCE_ROOT = fileURLToPath(new URL("../src/", import.meta.url));
const TYPE_SIZE_VALUE =
  /^(?:length:)?(?:[+-]?(?:\d*\.?\d+)(?:px|rem|em|ch|ex|vw|vh|vmin|vmax|pt|%)|(?:calc|clamp|min|max)\(.+\))$/u;
const ARBITRARY_TYPE_UTILITY = /\b(?:text|leading)-\[[^\]\n]+\]/gu;
const ARBITRARY_TYPE_MODIFIER =
  /\btext-(?:xs|sm|md|base|lg|xl|[2-9]xl)\/\[[^\]\n]+\]/gu;

function uiSourceFiles(directory: string): { path: string; text: string }[] {
  const entries = readdirSync(directory, { withFileTypes: true }).toSorted(
    (left, right) => left.name.localeCompare(right.name)
  );
  return entries.flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return uiSourceFiles(path);
    }
    return /\.tsx?$/u.test(entry.name)
      ? [
          {
            path: relative(UI_SOURCE_ROOT, path),
            text: readFileSync(path, "utf-8"),
          },
        ]
      : [];
  });
}

describe("component type scale", () => {
  const sources = uiSourceFiles(UI_SOURCE_ROOT);

  test("uses only the DESIGN.md type tokens and their line heights", () => {
    expect(sources.length).toBeGreaterThan(0);
    const violations = sources.flatMap(({ path, text }) =>
      text.split("\n").flatMap((line, index) => {
        const matches = [
          ...line.matchAll(ARBITRARY_TYPE_UTILITY),
          ...line.matchAll(ARBITRARY_TYPE_MODIFIER),
        ];
        return matches
          .filter(([token]) => {
            if (token.startsWith("leading-")) {
              return true;
            }
            const value = /\[([^\]]+)\]/u.exec(token)?.[1] ?? "";
            return TYPE_SIZE_VALUE.test(value);
          })
          .map(([token]) => `${path}:${index + 1}: ${token}`);
      })
    );

    expect(
      violations,
      "Use text-xs through text-9xl with their scale line heights. Do not set arbitrary font sizes or line heights (DESIGN.md)."
    ).toStrictEqual([]);
  });

  test("uses no inline font-size or line-height values", () => {
    const violations = sources.flatMap(({ path, text }) =>
      text
        .split("\n")
        .flatMap((line, index) =>
          /\b(?:fontSize|lineHeight)\s*:/u.test(line)
            ? [`${path}:${index + 1}: ${line.trim()}`]
            : []
        )
    );

    expect(
      violations,
      "Use a text-* utility with a DESIGN.md type token for font sizes and line heights."
    ).toStrictEqual([]);
  });
});
