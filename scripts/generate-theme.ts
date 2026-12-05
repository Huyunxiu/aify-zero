/**
 * Write the theme stylesheet, or diff it against what the stylesheet holds today.
 *
 * The tokens are not authored by hand: `packages/ui/src/theme` decides them from the
 * palette, and this script prints the result. `--diff` compares every step and token
 * with the values currently in `globals.css`, which is how a change here is reviewed
 * before it lands.
 *
 *   node --import tsx scripts/generate-theme.ts
 *   node --import tsx scripts/generate-theme.ts --diff
 *   node --import tsx scripts/generate-theme.ts --check
 */

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  COLOR_TOKEN_NAMES,
  SHADOW_NAMES,
  THEMES,
  buildTheme,
} from "../packages/ui/src/theme";
import type { ThemeSpec } from "../packages/ui/src/theme";
import type { Lch } from "../packages/ui/src/theme/lch";
import { lchToCss, lchToHex, parseColor } from "../packages/ui/src/theme/lch";
import type { Mode } from "../packages/ui/src/theme/palette";
import { RAMP_STEPS } from "../packages/ui/src/theme/ramp";

const ROOT = path.resolve(import.meta.dirname, "..");
const STYLESHEET_REL = "packages/ui/src/styles/globals.css";
const GENERATED_REL = "packages/ui/src/styles/theme.generated.css";
const OUTPUT = path.join(ROOT, GENERATED_REL);

const MODES: readonly Mode[] = ["light", "dark"];

/** A capture group that the pattern guarantees, named so it cannot be undefined. */
const group = (match: RegExpExecArray, index: number): string => {
  const value = match[index];
  if (value === undefined) {
    throw new Error(`pattern did not capture group ${index}`);
  }
  return value;
};

/** Read a `selector {` block, matching braces so a nested rule does not end it early. */
const readBlock = (css: string, selector: string): string => {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) {
    throw new Error(`no ${selector} block`);
  }
  let depth = 0;
  for (let index = start; index < css.length; index += 1) {
    const character = css[index];
    if (character === "{") {
      depth += 1;
    } else if (character === "}") {
      depth -= 1;
      if (depth === 0) {
        return css.slice(start, index + 1);
      }
    }
  }
  throw new Error(`unclosed ${selector} block`);
};

/** `--name: value` pairs, with comments and blank lines dropped. */
const readDeclarations = (block: string): Map<string, string> => {
  const declarations = new Map<string, string>();
  const body = block.slice(block.indexOf("{") + 1, block.lastIndexOf("}"));
  for (const chunk of body.split(";")) {
    const trimmed = chunk.replaceAll(/\/\*[\s\S]*?\*\//g, "").trim();
    if (!trimmed.startsWith("--")) {
      continue;
    }
    const colon = trimmed.indexOf(":");
    declarations.set(
      trimmed.slice(2, colon).trim(),
      trimmed
        .slice(colon + 1)
        .trim()
        .replaceAll(/\s+/g, " ")
    );
  }
  return declarations;
};

type Declarations = Map<string, string>;

/** `var(--name)` */
const VAR_REFERENCE = /^var\(--([\w-]+)\)$/;

/** `color-mix(in oklch, <color> <pct>%, <color> <pct>%)` */
const COLOR_MIX =
  /^color-mix\(\s*in oklch,\s*(.+?)\s+([\d.]+)%,\s*(.+?)\s+([\d.]+)%\s*\)$/;

/** Resolve one declaration to a color, following `var()` and `color-mix()`. */
const resolve = (declarations: Declarations, name: string, depth = 0): Lch => {
  if (depth > 8) {
    throw new Error(`var() cycle at --${name}`);
  }
  const value = declarations.get(name);
  if (value === undefined) {
    throw new Error(`--${name} is not declared`);
  }

  const reference = VAR_REFERENCE.exec(value);
  if (reference) {
    return resolve(declarations, group(reference, 1), depth + 1);
  }

  const mixed = COLOR_MIX.exec(value);
  if (mixed) {
    const left = resolveOperand(declarations, group(mixed, 1), depth);
    const right = resolveOperand(declarations, group(mixed, 3), depth);
    const leftWeight = Number(group(mixed, 2)) / 100;
    const rightWeight = Number(group(mixed, 4)) / 100;
    const ratio = leftWeight / (leftWeight + rightWeight);
    return [
      left[0] * ratio + right[0] * (1 - ratio),
      left[1] * ratio + right[1] * (1 - ratio),
      left[2] * ratio + right[2] * (1 - ratio),
      1,
    ];
  }

  return parseColor(value);
};

const resolveOperand = (
  declarations: Declarations,
  operand: string,
  depth: number
): Lch => {
  const reference = VAR_REFERENCE.exec(operand.trim());
  return reference
    ? resolve(declarations, group(reference, 1), depth + 1)
    : parseColor(operand.trim());
};

/** A file as it stands at a git ref, or null when the ref does not have it. */
const readAtRef = (ref: string, file: string): string | null => {
  try {
    return execFileSync("git", ["show", `${ref}:${file}`], {
      cwd: ROOT,
      encoding: "utf-8",
    });
  } catch {
    return null;
  }
};

/**
 * The declarations of both modes at a git ref.
 *
 * A ref before the theme was generated keeps its colours in `globals.css`; one after
 * keeps them in the generated file. Either way the two modes are a `:root` block and a
 * `.dark` block, so one parser reads both.
 */
const readAt = (ref: string): Record<Mode, Declarations> => {
  const css =
    readAtRef(ref, GENERATED_REL) ??
    readAtRef(ref, STYLESHEET_REL) ??
    undefined;
  if (css === undefined) {
    throw new Error(`${ref} has no stylesheet to compare against`);
  }
  return {
    light: readDeclarations(readBlock(css, ":root")),
    dark: readDeclarations(readBlock(css, ".dark")),
  };
};

const format = (value: number): string => value.toFixed(2);

/** What a translucent colour looks like once it sits on `surface`. */
const flatten = (color: Lch, surface: Lch): Lch => {
  const alpha = color[3] ?? 1;
  if (alpha >= 1) {
    return color;
  }
  return [
    color[0] * alpha + surface[0] * (1 - alpha),
    color[1] * alpha + surface[1] * (1 - alpha),
    color[2] * alpha + surface[2] * (1 - alpha),
    1,
  ];
};

type Row = {
  mode: Mode;
  token: string;
  kind: "ramp" | "token";
  before: string;
  after: string;
  delta: string;
  beforeHex: string;
  afterHex: string;
};

const HEADERS: Readonly<Record<keyof Row, string>> = {
  mode: "mode",
  token: "token",
  kind: "",
  before: "now L*",
  after: "new L*",
  delta: "ΔL*",
  beforeHex: "now hex",
  afterHex: "new hex",
};

const COLUMNS: readonly (keyof Row)[] = [
  "mode",
  "token",
  "before",
  "after",
  "delta",
  "beforeHex",
  "afterHex",
];

/** Print the delta between the pipeline and the stylesheet; return the worst ramp move. */
const diff = (ref: string, spec: ThemeSpec): number => {
  const current = readAt(ref);
  const theme = buildTheme(spec);
  const rows: Row[] = [];
  let worst = 0;

  for (const mode of MODES) {
    for (const step of RAMP_STEPS) {
      const before = resolve(current[mode], `neutral-${step}`);
      const after = theme.palettes[mode].neutral[step];
      worst = Math.max(worst, Math.abs(after[0] - before[0]));
      rows.push({
        mode,
        token: `neutral-${step}`,
        kind: "ramp",
        before: format(before[0]),
        after: format(after[0]),
        delta: format(after[0] - before[0]),
        beforeHex: lchToHex(before),
        afterHex: lchToHex(after),
      });
    }

    for (const token of COLOR_TOKEN_NAMES) {
      const after = flatten(
        theme.modes[mode].colors[token],
        theme.modes[mode].colors.background
      );
      let before: Lch | null;
      try {
        before = flatten(
          resolve(current[mode], token),
          theme.palettes[mode].neutral[10]
        );
      } catch {
        before = null;
      }
      rows.push({
        mode,
        token,
        kind: "token",
        before: before ? format(before[0]) : "—",
        after: format(after[0]),
        delta: before ? format(after[0] - before[0]) : "new",
        beforeHex: before ? lchToHex(before) : "—",
        afterHex: lchToHex(after),
      });
    }
  }

  const widths = Object.fromEntries(
    COLUMNS.map((column) => [
      column,
      Math.max(
        HEADERS[column].length,
        ...rows.map((row) => row[column].length)
      ),
    ])
  ) as Record<keyof Row, number>;

  const line = (row: Row): string =>
    COLUMNS.map((column) => row[column].padEnd(widths[column])).join("  ");

  console.log(line(HEADERS as unknown as Row));
  console.log(COLUMNS.map((column) => "-".repeat(widths[column])).join("  "));
  for (const row of rows) {
    const warn = row.kind === "ramp" && Math.abs(Number(row.delta)) > 0.5;
    console.log(`${line(row)}${warn ? "  ⚠" : ""}`);
  }
  console.log(
    `\nramp: largest ΔL* ${worst.toFixed(3)} against ${ref} (gate: below 0.5)`
  );
  return worst;
};

const render = (spec: ThemeSpec): string => {
  const theme = buildTheme(spec);
  const lines: string[] = [
    "/* Generated by scripts/generate-theme.ts. Do not edit by hand. */",
    "/* Values are the generator's; the repository formatter may reflow the lines. */",
    "",
  ];

  for (const mode of MODES) {
    lines.push(`${mode === "light" ? ":root" : ".dark"} {`);
    for (const token of COLOR_TOKEN_NAMES) {
      lines.push(`  --${token}: ${lchToCss(theme.modes[mode].colors[token])};`);
    }
    lines.push("");
    for (const step of RAMP_STEPS) {
      lines.push(
        `  --neutral-${step}: ${lchToCss(theme.palettes[mode].neutral[step])};`
      );
    }
    lines.push("");
    for (const name of SHADOW_NAMES) {
      lines.push(`  --elevation-${name}: ${theme.modes[mode].shadows[name]};`);
    }
    lines.push("}");
    lines.push("");
  }

  return lines.join("\n");
};

/**
 * Compare declarations rather than bytes: the repository formatter reflows the long
 * shadow values, so only a different value makes the committed file stale.
 */
const normalize = (css: string): string => css.replaceAll(/\s+/g, "");

const main = (): void => {
  const argv = process.argv.slice(2);
  const args = new Set(argv);
  const valueOf = (flag: string): string | undefined => {
    const at = argv[argv.indexOf(flag) + 1];
    return at && !at.startsWith("--") ? at : undefined;
  };

  const name = valueOf("--theme") ?? "linear";
  const spec = THEMES[name];
  if (spec === undefined) {
    console.error(
      `no theme named ${name}; known: ${Object.keys(THEMES).join(", ")}`
    );
    process.exitCode = 1;
    return;
  }

  if (args.has("--diff")) {
    if (diff(valueOf("--diff") ?? "HEAD", spec) >= 0.5) {
      console.error("\nthe ramp moved more than the gate allows");
      process.exitCode = 1;
    }
    return;
  }

  const css = render(spec);

  if (args.has("--check")) {
    if (normalize(readFileSync(OUTPUT, "utf-8")) !== normalize(css)) {
      console.error("theme.generated.css is stale; run without --check");
      process.exitCode = 1;
    }
    return;
  }

  // Only the shipping theme owns the file the stylesheet imports; any other theme is
  // written where the caller asks, so previewing one cannot change the interface.
  const target = valueOf("--out");
  if (target === undefined && name !== "linear") {
    console.error(`--theme ${name} needs --out <path>`);
    process.exitCode = 1;
    return;
  }
  const destination =
    target === undefined ? OUTPUT : path.resolve(ROOT, target);
  writeFileSync(destination, css);
  console.log(`wrote ${path.relative(ROOT, destination)}`);
};

main();
