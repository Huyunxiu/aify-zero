import { describe, expect, test } from "vitest";

import {
  buildCustomThemeSpec,
  CUSTOM_PALETTE,
  CUSTOM_PALETTE_SELECTOR,
  customPaletteMode,
  DEFAULT_CUSTOM_PALETTE,
  paletteChoiceNames,
  parseCustomPalette,
  renderCustomThemeSheet,
  serializeCustomPalette,
} from "../src/theme/custom";
import {
  buildTheme,
  modeThemeOf,
  TERMINAL_COLOR_INDICES,
} from "../src/theme/index";
import type { Lch } from "../src/theme/lch";
import { apcaContrast, hexToLch } from "../src/theme/lch";
import { RAMP_STEPS } from "../src/theme/ramp";
import { COLOR_TOKEN_NAMES, SHADOW_NAMES } from "../src/theme/recipe";
import { SHIPPING_PALETTE } from "../src/theme/themes";

const composite = (veil: Lch, surface: Lch): Lch => {
  const alpha = veil[3] ?? 1;
  return alpha >= 1
    ? veil
    : [
        veil[0] * alpha + surface[0] * (1 - alpha),
        veil[1] * alpha + surface[1] * (1 - alpha),
        veil[2] * alpha + surface[2] * (1 - alpha),
        1,
      ];
};

describe("custom palette mode", () => {
  test("chooses light when background lightness exceeds 50", () => {
    expect(customPaletteMode({ background: "#ffffff" })).toBe("light");
    expect(customPaletteMode({ background: "#f9f9fb" })).toBe("light");
    expect(customPaletteMode({ background: "#808080" })).toBe("light");
  });

  test("chooses dark when background lightness is 50 or below", () => {
    expect(customPaletteMode({ background: "#707070" })).toBe("dark");
    expect(customPaletteMode({ background: "#0f0f11" })).toBe("dark");
    expect(customPaletteMode({ background: "#000000" })).toBe("dark");
  });
});

describe("custom theme rendering", () => {
  test("emits a single :root.palette-custom block with every published token", () => {
    const css = renderCustomThemeSheet(DEFAULT_CUSTOM_PALETTE);
    expect(css.startsWith(`${CUSTOM_PALETTE_SELECTOR} {`)).toBeTruthy();

    for (const token of COLOR_TOKEN_NAMES) {
      expect(css, `missing --${token}`).toContain(`--${token}:`);
    }
    for (const step of RAMP_STEPS) {
      expect(css, `missing --neutral-${step}`).toContain(`--neutral-${step}:`);
    }
    for (const name of SHADOW_NAMES) {
      expect(css, `missing --elevation-${name}`).toContain(
        `--elevation-${name}:`
      );
    }
  });

  test("emits all 16 terminal variables in the custom stylesheet", () => {
    const css = renderCustomThemeSheet(DEFAULT_CUSTOM_PALETTE);
    for (const index of TERMINAL_COLOR_INDICES) {
      expect(css, `missing --terminal-${index}`).toContain(
        `--terminal-${index}:`
      );
    }
  });

  test("preserves the chosen accent lightness and hue in both light and dark modes", () => {
    const accentHex = "#1447e6";
    const expectedAccent = hexToLch(accentHex);

    for (const background of ["#f9f9fb", "#0f0f11"]) {
      const input = { background, accent: accentHex, contrast: 30 };
      const mode = customPaletteMode(input);
      const theme = buildTheme(buildCustomThemeSpec(input));
      const { primary } = modeThemeOf(theme, mode).modeTheme.colors;

      expect(Math.abs(primary[0] - expectedAccent[0])).toBeLessThan(1);
      expect(Math.abs(primary[2] - expectedAccent[2])).toBeLessThan(1);
    }
  });

  test("keeps readable contrast across custom backgrounds, accents, and contrasts", () => {
    const backgrounds = ["#0f0f11", "#141926", "#5e5e5e", "#858585", "#f7f3eb"];
    const accents = ["#1447e6", "#d946ef", "#16a34a", "#888888"];
    const contrasts = [0, 30, 100];

    for (const background of backgrounds) {
      for (const accent of accents) {
        for (const contrast of contrasts) {
          const input = { background, accent, contrast };
          const mode = customPaletteMode(input);
          const { colors, terminal } = modeThemeOf(
            buildTheme(buildCustomThemeSpec(input)),
            mode
          ).modeTheme;

          expect(
            apcaContrast(colors.foreground, colors.background),
            `${background}/${accent}/${contrast}: foreground contrast`
          ).toBeGreaterThanOrEqual(38);

          for (const slot of [
            1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14,
          ] as const) {
            expect(
              apcaContrast(terminal[slot], colors.background),
              `${background}/${accent}/${contrast}: terminal-${slot} contrast`
            ).toBeGreaterThanOrEqual(38);
          }

          expect(
            apcaContrast(colors["primary-foreground"], colors.primary),
            `${background}/${accent}/${contrast}: primary-foreground contrast`
          ).toBeGreaterThanOrEqual(38);

          for (const token of [
            "destructive",
            "warning",
            "info",
            "success",
          ] as const) {
            expect(
              apcaContrast(colors[token], colors.background),
              `${background}/${accent}/${contrast}: ${token} contrast`
            ).toBeGreaterThanOrEqual(38);
          }

          expect(colors.accent[3]).toBeLessThan(1);
          for (const surface of [
            colors.background,
            colors.card,
            colors.popover,
          ]) {
            const washed = composite(colors.accent, surface);
            expect(
              apcaContrast(colors["accent-foreground"], washed),
              `${background}/${accent}/${contrast}: accent-foreground on wash`
            ).toBeGreaterThanOrEqual(38);
          }
        }
      }
    }
  });
});

describe("custom palette storage", () => {
  test("serializes with derived mode and round-trips normalized inputs", () => {
    const raw = serializeCustomPalette({
      background: "#FFF",
      accent: "#1447E6",
      contrast: 120,
    });
    const parsedJson = JSON.parse(raw) as Record<string, unknown>;
    expect(parsedJson.mode).toBe("light");
    expect(parsedJson.background).toBe("#ffffff");
    expect(parsedJson.accent).toBe("#1447e6");
    expect(parsedJson.contrast).toBe(100);

    expect(parseCustomPalette(raw)).toStrictEqual({
      background: "#ffffff",
      accent: "#1447e6",
      contrast: 100,
    });
  });

  test("rejects malformed or incomplete payloads", () => {
    expect(parseCustomPalette(null)).toBeNull();
    expect(parseCustomPalette("")).toBeNull();
    expect(parseCustomPalette("not json")).toBeNull();
    expect(
      parseCustomPalette(
        JSON.stringify({ background: "red", accent: "#1447e6", contrast: 30 })
      )
    ).toBeNull();
    expect(
      parseCustomPalette(
        JSON.stringify({
          background: "#0f0f11",
          accent: "#1447e6",
          contrast: "30",
        })
      )
    ).toBeNull();
  });

  test("lists custom after built-in shipped palettes", () => {
    const choices = paletteChoiceNames();
    expect(choices).toContain(SHIPPING_PALETTE);
    expect(choices.at(-1)).toBe(CUSTOM_PALETTE);
  });
});
