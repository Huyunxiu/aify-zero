import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, test } from "vitest";

import enUS from "../src/i18n/locales/en-US/common.json";

const UI_SRC_ROOT = path.resolve(import.meta.dirname, "../src");
const UI_TESTS_ROOT = path.resolve(import.meta.dirname);
const GLOBALS_CSS = path.join(UI_SRC_ROOT, "styles/globals.css");

/** Collect every TypeScript source file under `dir`, skipping generated theme files. */
function collectUiSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "theme" || entry.name === "styles") {
        continue;
      }
      out.push(...collectUiSources(full));
      continue;
    }
    if (
      (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) &&
      !entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".test.tsx")
    ) {
      out.push(full);
    }
  }
  return out.toSorted();
}

function rel(file: string): string {
  return path.relative(path.resolve(UI_SRC_ROOT, ".."), file);
}

const SOURCES = collectUiSources(UI_SRC_ROOT).map((file) => ({
  file,
  relPath: rel(file),
  text: readFileSync(file, "utf-8"),
}));

/**
 * Standard Tailwind v4 palette names that bypass the generated theme when used with a
 * Tailwind shade (`-50`, `-100`, ..., `-950`). `neutral` steps `0..20, 30..100` are
 * palette tokens; Tailwind's `200..950` are not.
 */
const RAW_PALETTE_RE =
  /\b(?:bg|text|border|ring|fill|stroke|from|to|via)-(?:slate|gray|zinc|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|100|200|300|400|500|600|700|800|900|950)\b|\b(?:bg|text|border|ring|fill|stroke|from|to|via)-neutral-(?:200|300|400|500|600|700|800|900|950)\b/gu;

const ARBITRARY_COLOR_RE =
  /\b(?:bg|text|border|ring|fill|stroke)-\[(?:#|rgb|hsl)[^\]]+\]/gu;

/** Static SVG brand illustration assets that legitimately hold fixed vector fills. */
const ARBITRARY_COLOR_ALLOWLIST = new Set(["src/blocks/folder-icon.tsx"]);

const ARBITRARY_SHADOW_RE = /\bshadow-\[[^\]]+\]/gu;

/** Standard non-color Tailwind utilities that share `bg-`, `text-`, `border-`, `ring-`, or `fill-` prefixes. */
const STANDARD_NON_COLOR_SUFFIXES = new Set([
  "0",
  "1",
  "2",
  "2xl",
  "3",
  "3xl",
  "4",
  "4xl",
  "5xl",
  "6xl",
  "7xl",
  "8xl",
  "9xl",
  "auto",
  "b",
  "balance",
  "base",
  "black",
  "blend-color",
  "bottom",
  "box",
  "center",
  "clip",
  "clip-padding",
  "collapse",
  "color",
  "conic",
  "contain",
  "cover",
  "current",
  "dashed",
  "dotted",
  "double",
  "e",
  "ellipsis",
  "end",
  "fixed",
  "gradient",
  "hidden",
  "inherit",
  "inset",
  "justify",
  "l",
  "l-none",
  "left",
  "lg",
  "linear",
  "linear-to-b",
  "linear-to-r",
  "local",
  "md",
  "no",
  "none",
  "nowrap",
  "offset",
  "offset-2",
  "origin",
  "pretty",
  "r",
  "r-none",
  "radial",
  "radius",
  "repeat",
  "right",
  "s",
  "scroll",
  "separate",
  "shadow",
  "sm",
  "solid",
  "spacing",
  "start",
  "t",
  "top",
  "transparent",
  "white",
  "wrap",
  "x",
  "xl",
  "xs",
  "y",
]);

function definedColorTokens(): Set<string> {
  const css = readFileSync(GLOBALS_CSS, "utf-8");
  const tokens = new Set<string>();
  for (const match of css.matchAll(/--color-([a-z0-9-]+)\s*:/gu)) {
    if (match[1]) {
      tokens.add(match[1]);
    }
  }
  return tokens;
}

const FLOATING_PRIMITIVE_FILES = new Set([
  "src/components/combobox.tsx",
  "src/components/command.tsx",
  "src/components/context-menu.tsx",
  "src/components/dropdown-menu.tsx",
  "src/components/hover-card.tsx",
  "src/components/popover.tsx",
  "src/components/select.tsx",
]);

function flattenJsonStrings(
  node: unknown,
  prefix = ""
): { key: string; value: string }[] {
  if (typeof node === "string") {
    return [{ key: prefix, value: node }];
  }
  if (typeof node !== "object" || node === null) {
    return [];
  }
  const out: { key: string; value: string }[] = [];
  for (const [key, value] of Object.entries(node)) {
    const next = prefix === "" ? key : `${prefix}.${key}`;
    out.push(...flattenJsonStrings(value, next));
  }
  return out;
}

describe("UI design contract", () => {
  test("never uses raw Tailwind palette color classes", () => {
    const hits: string[] = [];
    for (const source of SOURCES) {
      const lines = source.text.split("\n");
      for (const [index, line] of lines.entries()) {
        for (const match of line.matchAll(RAW_PALETTE_RE)) {
          hits.push(`${source.relPath}:${index + 1} -> ${match[0]}`);
        }
      }
    }
    expect(hits).toStrictEqual([]);
  });

  test("never invents literal hex, rgb, or hsl colors outside static SVG assets", () => {
    const hits: string[] = [];
    for (const source of SOURCES) {
      if (ARBITRARY_COLOR_ALLOWLIST.has(source.relPath)) {
        continue;
      }
      const lines = source.text.split("\n");
      for (const [index, line] of lines.entries()) {
        for (const match of line.matchAll(ARBITRARY_COLOR_RE)) {
          hits.push(`${source.relPath}:${index + 1} -> ${match[0]}`);
        }
      }
    }
    expect(hits).toStrictEqual([]);
  });

  test("never invents arbitrary shadows without theme variables", () => {
    const hits: string[] = [];
    for (const source of SOURCES) {
      const lines = source.text.split("\n");
      for (const [index, line] of lines.entries()) {
        for (const match of line.matchAll(ARBITRARY_SHADOW_RE)) {
          if (
            !match[0].includes("var(--") &&
            !match[0].includes("--theme(--")
          ) {
            hits.push(`${source.relPath}:${index + 1} -> ${match[0]}`);
          }
        }
      }
    }
    expect(hits).toStrictEqual([]);
  });

  test("never references undefined color utilities like bg-selected", () => {
    const themeColors = definedColorTokens();
    const hits: string[] = [];
    const directionalTokenRe =
      /^(?:x|y|t|r|b|l|s|e)-(?:0|2|4|8|transparent|current|border|input|ring|primary|destructive|muted|accent|popover|card|sidebar|warning|info|success|neutral-\d+)$/u;
    const rawScaleRe =
      /^(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+$/u;
    const utilityRe =
      /(?<![a-zA-Z0-9_-])(?:(?:hover|focus|focus-visible|active|dark|disabled|group-hover|aria-expanded|aria-selected|data-\[[^\]]+\]):)*(bg|text|border|ring|fill)-([a-z][a-z0-9-]*)(?:\/\d+)?(?![a-zA-Z0-9_-])/gu;

    for (const source of SOURCES) {
      for (const match of source.text.matchAll(utilityRe)) {
        const [, prefix, token] = match;
        if (!prefix || !token) {
          continue;
        }
        if (
          themeColors.has(token) ||
          STANDARD_NON_COLOR_SUFFIXES.has(token) ||
          directionalTokenRe.test(token) ||
          rawScaleRe.test(token) ||
          token.startsWith("offset-")
        ) {
          continue;
        }
        hits.push(`${source.relPath} -> ${prefix}-${token}`);
      }
    }
    expect(hits).toStrictEqual([]);
  });

  test("pairs dark:bg-input/30 with dark:hover:bg-accent when hover:bg-accent is used", () => {
    const hits: string[] = [];
    for (const source of SOURCES) {
      const lines = source.text.split("\n");
      for (const [index, line] of lines.entries()) {
        if (
          line.includes("dark:bg-input/30") &&
          line.includes("hover:bg-accent") &&
          !line.includes("dark:hover:bg-accent")
        ) {
          hits.push(`${source.relPath}:${index + 1}`);
        }
      }
    }
    expect(hits).toStrictEqual([]);
  });

  test("never uses opaque hover:bg-muted inside floating primitives", () => {
    const hits: string[] = [];
    for (const source of SOURCES) {
      if (!FLOATING_PRIMITIVE_FILES.has(source.relPath)) {
        continue;
      }
      if (source.text.includes("hover:bg-muted")) {
        hits.push(source.relPath);
      }
    }
    expect(hits).toStrictEqual([]);
  });

  test("uses Bot and Approval Policy in en-US UI strings instead of Agent or Permission mode", () => {
    const hits: string[] = [];
    for (const { key, value } of flattenJsonStrings(enUS)) {
      const withoutAllowed = value.replaceAll(
        /\b(?:subagent|user-agent)\b/giu,
        ""
      );
      if (/\bagent\b/iu.test(withoutAllowed)) {
        hits.push(`${key}: uses "agent" (${value})`);
      }
      if (/\bpermission mode\b/iu.test(value)) {
        hits.push(`${key}: uses "permission mode" (${value})`);
      }
    }
    expect(hits).toStrictEqual([]);
  });

  test("never uses floating void i18n.changeLanguage in UI tests", () => {
    const hits: string[] = [];
    for (const entry of readdirSync(UI_TESTS_ROOT, { withFileTypes: true })) {
      if (
        !entry.isFile() ||
        (!entry.name.endsWith(".test.ts") && !entry.name.endsWith(".test.tsx"))
      ) {
        continue;
      }
      const text = readFileSync(path.join(UI_TESTS_ROOT, entry.name), "utf-8");
      if (/void\s+i18n\.changeLanguage\s*\(/u.test(text)) {
        hits.push(entry.name);
      }
    }
    expect(hits).toStrictEqual([]);
  });

  test("never uses hover:bg-muted inside PopoverContent blocks", () => {
    const hits: string[] = [];
    for (const source of SOURCES) {
      for (const match of source.text.matchAll(
        /<PopoverContent[\s\S]*?<\/PopoverContent>/gu
      )) {
        if (match[0].includes("hover:bg-muted")) {
          hits.push(source.relPath);
        }
      }
    }
    expect(hits).toStrictEqual([]);
  });
});
