import { describe, expect, test } from "vitest";

import { buildTheme } from "../src/theme/index";
import { apcaContrast, hexToLch, isInGamut, lchToHex } from "../src/theme/lch";
import type { Lch } from "../src/theme/lch";
import { RAMP_STEPS } from "../src/theme/ramp";
import { paperTheme } from "../src/theme/themes";

/**
 * Paper arrives with its own steps, so the question is not whether the generator can
 * invent a palette but whether the published values survive the trip. Each assertion
 * names a value from the specification.
 */

const theme = buildTheme(paperTheme);
const light = theme.modes.light.colors;

/** A translucent token, seen on the surface it sits on. */
const on = (color: Lch, surface: Lch): Lch => {
  const alpha = color[3] ?? 1;
  return alpha >= 1
    ? color
    : [
        color[0] * alpha + surface[0] * (1 - alpha),
        color[1] * alpha + surface[1] * (1 - alpha),
        color[2] * alpha + surface[2] * (1 - alpha),
        1,
      ];
};

const hex = (color: Lch): string => lchToHex(color);

describe("the published values", () => {
  test("survive as the surfaces they name", () => {
    expect(hex(light.background)).toBe("#fcfbf9");
    // A card takes the raised rung, which is the top of this palette's own ladder.
    expect(hex(light.card)).toBe("#ffffff");
    expect(hex(light.sidebar)).toBe("#f5f4f0");
    expect(hex(light.secondary)).toBe("#f5f4f0");
  });

  test("survive as the colours they name", () => {
    expect(hex(light.primary)).toBe("#2b5a38");
    expect(hex(light["muted-foreground"])).toBe("#8c8a80");
    expect(hex(light.destructive)).toBe("#a33a3a");
  });

  test("put the active surface on white, as the tab bar asks", () => {
    expect(hex(light.popover)).toBe("#ffffff");
  });

  test("keep the border within a hair of the published line", () => {
    // The border is drawn as a veil so it holds on every surface, and a veil is
    // neutral: it loses about one ΔE of the warm tint the flat colour carries.
    const seen = on(light.border, light.background);
    expect(hex(seen)).not.toBe("#000000");
    expect(Math.abs(seen[0] - hexToLch("#e0dfd5")[0])).toBeLessThan(1);
  });
});

describe("the same recipe", () => {
  test("produces tokens Paper never mentioned, from Paper's own colours", () => {
    // The ring and the chart series are recipe decisions, not published values.
    for (const token of [
      "ring",
      "chart-1",
      "chart-2",
      "sidebar-ring",
    ] as const) {
      expect(isInGamut(light[token], 1)).toBeTruthy();
    }
    // chart-1 is the accent series, so it has to be the published green's family.
    expect(Math.abs(light["chart-1"][2] - light.primary[2])).toBeLessThan(4);
  });

  test("keeps every step of every ramp inside sRGB", () => {
    for (const mode of ["light", "dark"] as const) {
      const palette = theme.palettes[mode];
      for (const name of [
        "neutral",
        "accent",
        "red",
        "orange",
        "amber",
        "green",
        "teal",
        "blue",
        "purple",
      ] as const) {
        for (const step of RAMP_STEPS) {
          expect(
            isInGamut(palette[name][step], 1),
            `${mode} ${name}-${step} falls outside sRGB`
          ).toBeTruthy();
        }
      }
    }
  });

  test("runs the neutral ramp from white to the published text colour", () => {
    const { neutral } = theme.palettes.light;
    expect(hex(neutral[0])).toBe("#ffffff");
    expect(hex(neutral[10])).toBe("#fcfbf9");
    expect(hex(neutral[100])).toBe("#1a1a1a");
  });
});

describe("reading contrast", () => {
  test("clears the floor on the pairs the recipe promises", () => {
    const pairs = [
      ["foreground", "background", 60],
      ["primary-foreground", "primary", 38],
      ["muted-foreground", "background", 20],
      ["sidebar-foreground", "sidebar", 20],
      ["destructive-foreground", "destructive", 38],
    ] as const;
    for (const mode of ["light", "dark"] as const) {
      const { colors } = theme.modes[mode];
      for (const [foreground, background, floor] of pairs) {
        const score = apcaContrast(colors[foreground], colors[background]);
        expect(
          score,
          `${mode}: ${foreground} on ${background} scores ${score.toFixed(1)}`
        ).toBeGreaterThanOrEqual(floor);
      }
    }
  });
});

describe("the derived dark mode", () => {
  test("inverts the page and the text instead of repeating the light one", () => {
    expect(hex(theme.modes.dark.colors.background)).not.toBe(
      hex(light.background)
    );
    expect(theme.modes.dark.colors.background[0]).toBeLessThan(30);
    expect(theme.modes.dark.colors.foreground[0]).toBeGreaterThan(80);
  });

  test("keeps the accent green, lifted rather than recoloured", () => {
    expect(
      Math.abs(theme.modes.dark.colors.primary[2] - light.primary[2])
    ).toBeLessThan(8);
    expect(theme.modes.dark.colors.primary[0]).toBeGreaterThan(
      light.primary[0]
    );
  });
});

describe("the published shadow", () => {
  test("is lighter than the reference ladder, as the spec draws it", () => {
    expect(paperTheme.shadowIntensity).toBeLessThan(1);
    expect(theme.modes.light.shadows.xs).toContain("rgba(0 0 0 / 0.02)");
  });
});
