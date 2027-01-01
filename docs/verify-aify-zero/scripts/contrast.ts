/**
 * Measure the minimum text contrast under Transparency for every Theme, Mode, and Level.
 *
 * Usage: `vp exec tsx docs/verify-aify-zero/scripts/contrast.ts`.
 * The script prints a JSON map with the lowest contrast ratio for the sidebar and reading
 * pane over the worst-case backdrop. Use the output as acceptance evidence; do not copy
 * the calculation into a one-off probe.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { configurePlaywrightEnv } from "../../../scripts/playwright-env.js";

configurePlaywrightEnv();
const { chromium } = await import("@playwright/test");

const ROOT = path.resolve(fileURLToPath(new URL("../../../", import.meta.url)));

type ThemeCase = {
  readonly theme: string;
  readonly mode: string;
  readonly dark: boolean;
};

const THEME_CASES: readonly ThemeCase[] = [
  { dark: false, mode: "light", theme: "system" },
  { dark: true, mode: "dark", theme: "system" },
  { dark: true, mode: "dark", theme: "slate" },
  { dark: true, mode: "dark", theme: "cinder" },
  { dark: false, mode: "light", theme: "frost" },
  { dark: false, mode: "light", theme: "paper" },
];

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  // tsx keeps function names with a __name helper. Define it in the page before evaluate.
  await page.addScriptTag({ content: "globalThis.__name = (fn) => fn;" });
  await page.setContent(
    '<!doctype html><html data-transparency><body><main class="island"></main></body></html>'
  );
  for (const file of new Set(THEME_CASES.map((entry) => entry.theme))) {
    await page.addStyleTag({
      content: readFileSync(
        path.join(ROOT, "packages/ui/src/theme/themes", `${file}.css`),
        "utf-8"
      ),
    });
  }
  await page.addStyleTag({
    content: readFileSync(
      path.join(ROOT, "packages/ui/src/theme/transparency.css"),
      "utf-8"
    ),
  });

  const report = await page.evaluate((cases: readonly ThemeCase[]) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("A 2D canvas is required");
    }

    const luminance = (...colors: string[]): number => {
      context.clearRect(0, 0, 1, 1);
      for (const color of colors) {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
      }
      const { data } = context.getImageData(0, 0, 1, 1);
      const channels = [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0];
      const weights = [0.2126, 0.7152, 0.0722];
      return channels
        .map((channel) => channel / 255)
        .map((value) =>
          value <= 0.040_45 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
        )
        .reduce((sum, value, index) => sum + value * (weights[index] ?? 0), 0);
    };

    const result: Record<string, Record<string, number>> = {};
    for (const entry of cases) {
      const root = document.documentElement;
      if (entry.theme === "system") {
        delete root.dataset.theme;
      } else {
        root.dataset.theme = entry.theme;
      }
      root.classList.toggle("dark", entry.dark);
      const key = `${entry.theme} ${entry.mode}`;
      const minimums: Record<string, number> = {};
      for (let level = 0; level <= 100; level += 1) {
        root.style.setProperty("--transparency-level", String(level / 100));
        const computed = getComputedStyle(root);
        const tint = getComputedStyle(document.body, "::after").backgroundColor;
        const pane = getComputedStyle(
          document.querySelector("main") ?? document.body
        ).backgroundColor;
        for (const area of ["sidebar", "pane"] as const) {
          const background = luminance(
            entry.dark ? "white" : "black",
            tint,
            area === "pane" ? pane : "transparent"
          );
          const tokens =
            area === "pane"
              ? (["--muted-foreground", "--aify-text-primary"] as const)
              : (["--muted-foreground", "--aify-text-sidebar"] as const);
          for (const token of tokens) {
            const foreground = luminance(computed.getPropertyValue(token));
            const id = `${area} ${token}`;
            const bright = Math.max(foreground, background);
            const dark = Math.min(foreground, background);
            const ratio = (bright + 0.05) / (dark + 0.05);
            minimums[id] = Math.min(
              minimums[id] ?? Number.POSITIVE_INFINITY,
              ratio
            );
          }
        }
      }
      result[key] = Object.fromEntries(
        Object.entries(minimums).map(([name, value]) => [
          name,
          Number(value.toFixed(2)),
        ])
      );
    }
    return result;
  }, THEME_CASES);

  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
