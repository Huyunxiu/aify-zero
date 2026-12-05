import { describe, expect, test } from "vitest";

import { buildTheme } from "../src/theme/index";
import {
  apcaContrast,
  isInGamut,
  lchToCss,
  parseOklch,
} from "../src/theme/lch";
import { buildPalette } from "../src/theme/palette";
import type { Mode } from "../src/theme/palette";
import { RAMP_STEPS } from "../src/theme/ramp";
import type { ColorTokenName } from "../src/theme/recipe";
import { shadowOpacity } from "../src/theme/recipe";
import { linearTheme } from "../src/theme/themes/linear";

/**
 * The ramps and the token map are generated, so the properties that make them usable
 * are asserted here rather than read off a screenshot: steps must be ordered, must fit
 * in sRGB, and must keep the reading contrast the interface promises.
 */

const theme = buildTheme(linearTheme);
const MODES: Mode[] = ["light", "dark"];

describe("a ramp", () => {
  test("runs from one end to the other without repeating itself", () => {
    for (const mode of MODES) {
      const { neutral } = theme.palettes[mode];
      // A light mode counts down from white; a dark one counts up from black.
      const direction = mode === "light" ? -1 : 1;
      const [firstStep] = RAMP_STEPS;
      let [previous] = neutral[firstStep];
      for (const step of RAMP_STEPS.slice(1)) {
        const [current] = neutral[step];
        expect(
          Math.sign(current - previous),
          `step ${step} must keep moving in the ${mode} direction`
        ).toBe(direction);
        previous = current;
      }
    }
  });

  test("stays inside sRGB at every step, of every colour", () => {
    for (const mode of MODES) {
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

  test("pins its ends to the page and to the text", () => {
    for (const mode of MODES) {
      const { neutral } = theme.palettes[mode];
      const surface = linearTheme.modes[mode];
      expect(neutral[10][0]).toBeCloseTo(surface.background[0], 6);
      expect(neutral[100][0]).toBeCloseTo(surface.foreground[0], 6);
      expect(neutral[0][0]).toBeCloseTo(surface.extreme[0], 0);
    }
  });

  test("keeps the fine hover steps finer than the surface steps", () => {
    const { neutral } = theme.palettes.light;
    const hover = neutral[11][0] - neutral[12][0];
    const surface = neutral[30][0] - neutral[40][0];
    expect(hover).toBeGreaterThan(0);
    expect(hover).toBeLessThan(surface / 5);
  });
});

describe("the accent", () => {
  test("lands on the brand colour in the light mode", () => {
    const { primary } = theme.modes.light.colors;
    const brand = parseOklch("oklch(0.488 0.243 264.376)");
    expect(primary[0]).toBeCloseTo(brand[0], 0);
    expect(primary[1]).toBeCloseTo(brand[1], 0);
  });

  test("lifts in the dark mode instead of repeating the light value", () => {
    expect(theme.modes.dark.colors.primary[0]).toBeGreaterThan(
      theme.modes.light.colors.primary[0] + 5
    );
  });

  test("does not move the neutral ramp", () => {
    const other = buildPalette(
      { ...linearTheme, accent: parseOklch("oklch(0.7 0.18 140)") },
      "light"
    );
    for (const step of RAMP_STEPS) {
      expect(lchToCss(other.neutral[step])).toBe(
        lchToCss(theme.palettes.light.neutral[step])
      );
    }
  });

  test("keeps the ring quieter than the button", () => {
    const { ring } = theme.modes.light.colors;
    const { primary } = theme.modes.light.colors;
    expect(ring[1]).toBeLessThan(primary[1]);
  });
});

describe("the surfaces", () => {
  test("lift the popover off the page in both modes", () => {
    for (const mode of MODES) {
      const { colors } = theme.modes[mode];
      const distance = Math.abs(colors.popover[0] - colors.background[0]);
      expect(
        distance,
        `${mode} popover does not separate from the page`
      ).toBeGreaterThan(1.5);
    }
  });

  test("keep the sidebar behind the page, in both modes", () => {
    for (const mode of MODES) {
      const { colors } = theme.modes[mode];
      // The sidebar recedes: it is darker than the page whether the page is light or
      // dark, which is what makes the content read as being in front.
      expect(
        colors.sidebar[0],
        `${mode}: the sidebar should sit below the page`
      ).toBeLessThan(colors.background[0]);
    }
  });

  test("draw the border as a veil, so it works on any surface", () => {
    for (const mode of MODES) {
      const { border } = theme.modes[mode].colors;
      expect(border[3]).toBeLessThan(1);
      expect(border[3]).toBeGreaterThan(0);
    }
  });

  test("keep the controls off every surface they are drawn on", () => {
    // A control surface is drawn on the page, on a card and inside a popup, so it cannot
    // share a step with any of them. It did: in dark, `--muted`, `--secondary` and
    // `--accent` all took the step `--popover` had, and a muted chip inside a popup
    // measured no distance from it at all.
    const surfaces = ["background", "card", "popover"] as const;
    const controls = ["muted", "secondary", "accent"] as const;

    for (const mode of MODES) {
      const { colors } = theme.modes[mode];
      for (const control of controls) {
        for (const surface of surfaces) {
          expect(
            Math.abs(colors[control][0] - colors[surface][0]),
            `${mode}: ${control} and ${surface} take the same step`
          ).toBeGreaterThan(1);
        }
      }
    }
  });
});

describe("reading contrast", () => {
  const pairs: readonly (readonly [ColorTokenName, ColorTokenName, number])[] =
    [
      ["foreground", "background", 60],
      ["muted-foreground", "background", 20],
      ["primary-foreground", "primary", 38],
      ["secondary-foreground", "secondary", 38],
      ["accent-foreground", "accent", 38],
      ["destructive-foreground", "destructive", 38],
      ["sidebar-foreground", "sidebar", 20],
      ["popover-foreground", "popover", 38],
    ];

  test("clears the floor on every pair, in both modes", () => {
    for (const mode of MODES) {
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

describe("the shadows", () => {
  test("use a different geometry per mode, not only a different alpha", () => {
    const light = theme.modes.light.shadows.lg;
    const dark = theme.modes.dark.shadows.lg;
    expect(light).not.toBe(dark);
    // A dark page needs the short offset: the first layer must stay near the edge.
    expect(dark).toContain("0px 0.5px 1px 0px");
    expect(light).toContain("0px 1px 1px -0.5px");
  });

  test("stack progressively, so a larger shadow contains the smaller one", () => {
    for (const mode of MODES) {
      const { shadows } = theme.modes[mode];
      const order = ["2xs", "xs", "sm", "md", "lg", "xl", "2xl"] as const;
      let previous = shadows[order[0]];
      for (const name of order.slice(1)) {
        const current = shadows[name];
        expect(
          current.length,
          `${mode}: ${name} must add a layer`
        ).toBeGreaterThan(previous.length);
        expect(current).toContain(previous);
        previous = current;
      }
    }
  });

  test("deepen when the reader asks for more contrast", () => {
    expect(shadowOpacity("dark", 100)).toBeGreaterThan(
      shadowOpacity("dark", 30)
    );
    expect(shadowOpacity("light", 0)).toBe(shadowOpacity("light", 30));
  });
});
