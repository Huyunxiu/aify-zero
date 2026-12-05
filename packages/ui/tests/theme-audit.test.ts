import { describe, expect, test } from "vitest";

import { buildTheme } from "../src/theme/index";
import type { Lch } from "../src/theme/lch";
import {
  apcaContrast,
  isInGamut,
  lchToCss,
  parseOklch,
} from "../src/theme/lch";
import { buildPalette } from "../src/theme/palette";
import type { Mode, ThemeSpec } from "../src/theme/palette";
import { RAMP_STEPS } from "../src/theme/ramp";
import type { ColorTokenName } from "../src/theme/recipe";
import { shadowOpacity } from "../src/theme/recipe";
import { linearTheme, THEMES } from "../src/theme/themes";
import type { PaletteName } from "../src/theme/themes";

/**
 * The ramps and the token map are generated, so the properties that make them usable
 * are asserted here rather than read off a screenshot: steps must be ordered, must fit
 * in sRGB, and must keep the reading contrast the interface promises.
 *
 * Every palette is audited, not only the one the interface ships with. A property that
 * only one palette can hold — it generates its ramps, or it takes the brand colour — is
 * asserted in the section for that palette at the end.
 */

const PALETTES = Object.entries(THEMES) as [PaletteName, ThemeSpec][];
const MODES: Mode[] = ["light", "dark"];

/** Composite a translucent wash over an opaque surface. */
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

describe("a ramp", () => {
  test("runs from one end to the other without turning around", () => {
    for (const [name, spec] of PALETTES) {
      const theme = buildTheme(spec);
      // A generated ramp spaces every step. A palette that arrives with its own steps
      // may collapse neighbours onto one colour, so it may hold still but never turn.
      const spaced = spec.overrides === undefined;
      for (const mode of MODES) {
        const { neutral } = theme.palettes[mode];
        // A light mode counts down from white; a dark one counts up from black.
        const direction = mode === "light" ? -1 : 1;
        // Holding still is a movement a palette with its own steps may make; turning
        // around never is.
        const allowed = spaced ? [direction] : [direction, 0];
        const [firstStep] = RAMP_STEPS;
        let [previous] = neutral[firstStep];
        for (const step of RAMP_STEPS.slice(1)) {
          const [current] = neutral[step];
          expect(
            allowed,
            `${name} ${mode}: step ${step} must move ${spaced ? "in the direction" : "with or toward"} ${mode}`
          ).toContain(Math.sign(current - previous));
          previous = current;
        }
      }
    }
  });

  test("stays inside sRGB at every step, of every colour", () => {
    for (const [name, spec] of PALETTES) {
      const theme = buildTheme(spec);
      for (const mode of MODES) {
        const palette = theme.palettes[mode];
        for (const color of [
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
              isInGamut(palette[color][step], 1),
              `${name} ${mode} ${color}-${step} falls outside sRGB`
            ).toBeTruthy();
          }
        }
      }
    }
  });

  test("pins its ends to the page and to the text", () => {
    for (const [name, spec] of PALETTES) {
      const theme = buildTheme(spec);
      for (const mode of MODES) {
        const { neutral } = theme.palettes[mode];
        const surface = spec.modes[mode];
        expect(neutral[10][0], `${name} ${mode}: step 10`).toBeCloseTo(
          surface.background[0],
          6
        );
        expect(neutral[100][0], `${name} ${mode}: step 100`).toBeCloseTo(
          surface.foreground[0],
          6
        );
        expect(neutral[0][0], `${name} ${mode}: step 0`).toBeCloseTo(
          surface.extreme[0],
          0
        );
      }
    }
  });

  test("snaps L* 100 and L* 0 to pure white and pure black", () => {
    expect(lchToCss([100, 15, 280, 1])).toBe("oklch(1 0 0)");
    expect(lchToCss([0, 15, 280, 1])).toBe("oklch(0 0 0)");
  });

  test("collapses surface steps at contrast 0 while keeping text readable", () => {
    const flat = buildPalette({ ...linearTheme, contrast: 0 }, "dark");
    expect(flat.neutral[18][0]).toBeCloseTo(flat.neutral[10][0], 5);
    expect(
      apcaContrast(flat.neutral[70], flat.neutral[10])
    ).toBeGreaterThanOrEqual(20);
  });
});

describe("the accent", () => {
  test("lifts in the dark mode instead of repeating the light value", () => {
    for (const [name, spec] of PALETTES) {
      const theme = buildTheme(spec);
      expect(
        theme.modes.dark.colors.primary[0],
        `${name}: the accent must lift with the mode`
      ).toBeGreaterThan(theme.modes.light.colors.primary[0] + 5);
    }
  });

  test("does not move the neutral ramp", () => {
    for (const [name, spec] of PALETTES) {
      const theme = buildTheme(spec);
      const other = buildPalette(
        { ...spec, accent: parseOklch("oklch(0.7 0.18 140)") },
        "light"
      );
      for (const step of RAMP_STEPS) {
        expect(
          lchToCss(other.neutral[step]),
          `${name}: step ${step} moved with the accent`
        ).toBe(lchToCss(theme.palettes.light.neutral[step]));
      }
    }
  });
});

describe("the surfaces", () => {
  test("step up from the page to the card to the popover", () => {
    for (const [name, spec] of PALETTES) {
      const theme = buildTheme(spec);
      for (const mode of MODES) {
        const { colors } = theme.modes[mode];
        // The ladder: whatever the palette, a card sits at or above its page and a
        // popover at or above the card, in both modes.
        expect(
          colors.card[0],
          `${name} ${mode}: the card must not sink below the page`
        ).toBeGreaterThanOrEqual(colors.background[0]);
        expect(
          colors.popover[0],
          `${name} ${mode}: the popover must not sink below the card`
        ).toBeGreaterThanOrEqual(colors.card[0]);
      }
    }
  });

  test("keep the sidebar behind the page, in both modes", () => {
    for (const [name, spec] of PALETTES) {
      const theme = buildTheme(spec);
      for (const mode of MODES) {
        const { colors } = theme.modes[mode];
        // The sidebar recedes: it is darker than the page whether the page is light or
        // dark, which is what makes the content read as being in front.
        expect(
          colors.sidebar[0],
          `${name} ${mode}: the sidebar should sit below the page`
        ).toBeLessThan(colors.background[0]);
      }
    }
  });

  test("draw the border as a veil, so it works on any surface", () => {
    for (const [name, spec] of PALETTES) {
      const theme = buildTheme(spec);
      for (const mode of MODES) {
        const { border } = theme.modes[mode].colors;
        expect(
          border[3],
          `${name} ${mode}: the border is not a veil`
        ).toBeLessThan(1);
        expect(border[3]).toBeGreaterThan(0);
      }
    }
  });

  test("keep the controls off every surface they are drawn on", () => {
    // Opaque control surfaces are drawn on the page, on a card and inside a popup, so
    // they cannot share a step with any of them.
    const surfaces = ["background", "card", "popover"] as const;
    const controls = ["muted", "secondary"] as const;

    for (const [name, spec] of PALETTES) {
      const theme = buildTheme(spec);
      for (const mode of MODES) {
        const { colors } = theme.modes[mode];
        for (const control of controls) {
          for (const surface of surfaces) {
            expect(
              Math.abs(colors[control][0] - colors[surface][0]),
              `${name} ${mode}: ${control} and ${surface} take the same step`
            ).toBeGreaterThan(1);
          }
        }
      }
    }
  });

  test("draw accent as a wash, so hover lifts on every surface", () => {
    const surfaces = ["background", "card", "popover"] as const;
    for (const [name, spec] of PALETTES) {
      const theme = buildTheme(spec);
      for (const mode of MODES) {
        const { colors } = theme.modes[mode];
        expect(
          colors.accent[3],
          `${name} ${mode}: accent must be a translucent veil`
        ).toBeGreaterThan(0);
        expect(colors.accent[3]).toBeLessThan(1);

        for (const surface of surfaces) {
          const seen = composite(colors.accent, colors[surface]);
          const lift =
            mode === "light"
              ? colors[surface][0] - seen[0]
              : seen[0] - colors[surface][0];
          expect(
            lift,
            `${name} ${mode}: accent on ${surface} must lift away from background`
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
      ["card-foreground", "card", 38],
      ["primary-foreground", "primary", 38],
      ["secondary-foreground", "secondary", 38],
      ["destructive-foreground", "destructive", 38],
      ["warning-foreground", "warning", 38],
      ["info-foreground", "info", 38],
      ["success-foreground", "success", 38],
      ["sidebar-foreground", "sidebar", 20],
      ["sidebar-primary-foreground", "sidebar-primary", 38],
      ["sidebar-accent-foreground", "sidebar-accent", 38],
      ["popover-foreground", "popover", 38],
      ["destructive", "background", 38],
      ["warning", "background", 38],
      ["info", "background", 38],
      ["success", "background", 38],
    ];

  test("clears the floor on every pair, in both modes", () => {
    for (const [name, spec] of PALETTES) {
      const theme = buildTheme(spec);
      for (const mode of MODES) {
        const { colors } = theme.modes[mode];
        for (const [foreground, background, floor] of pairs) {
          const score = apcaContrast(colors[foreground], colors[background]);
          expect(
            score,
            `${name} ${mode}: ${foreground} on ${background} scores ${score.toFixed(1)}`
          ).toBeGreaterThanOrEqual(floor);
        }
      }
    }
  });

  test("keeps accent-foreground readable over the accent wash on every surface", () => {
    const surfaces = ["background", "card", "popover"] as const;
    for (const [name, spec] of PALETTES) {
      const theme = buildTheme(spec);
      for (const mode of MODES) {
        const { colors } = theme.modes[mode];
        for (const surface of surfaces) {
          const seen = composite(colors.accent, colors[surface]);
          const score = apcaContrast(colors["accent-foreground"], seen);
          expect(
            score,
            `${name} ${mode}: accent-foreground on accent/${surface} scores ${score.toFixed(1)}`
          ).toBeGreaterThanOrEqual(38);
        }
      }
    }
  });
});

describe("the shadows", () => {
  test("use a different geometry per mode, not only a different alpha", () => {
    for (const [name, spec] of PALETTES) {
      const theme = buildTheme(spec);
      const light = theme.modes.light.shadows.lg;
      const dark = theme.modes.dark.shadows.lg;
      expect(light, `${name}: the two modes share one shadow`).not.toBe(dark);
      // A dark page needs the short offset: the first layer must stay near the edge.
      expect(dark, `${name}: the dark offset is wrong`).toContain(
        "0px 0.5px 1px 0px"
      );
      expect(light, `${name}: the light offset is wrong`).toContain(
        "0px 1px 1px -0.5px"
      );
    }
  });

  test("stack progressively, so a larger shadow contains the smaller one", () => {
    for (const [name, spec] of PALETTES) {
      const theme = buildTheme(spec);
      for (const mode of MODES) {
        const { shadows } = theme.modes[mode];
        const order = ["2xs", "xs", "sm", "md", "lg", "xl", "2xl"] as const;
        let previous = shadows[order[0]];
        for (const shadow of order.slice(1)) {
          const current = shadows[shadow];
          expect(
            current.length,
            `${name} ${mode}: ${shadow} must add a layer`
          ).toBeGreaterThan(previous.length);
          expect(current).toContain(previous);
          previous = current;
        }
      }
    }
  });

  test("deepen when the reader asks for more contrast", () => {
    expect(shadowOpacity("dark", 100)).toBeGreaterThan(
      shadowOpacity("dark", 30)
    );
    expect(shadowOpacity("light", 0)).toBe(shadowOpacity("light", 30));
  });

  test("amplifies dark shadows faster than light ones when contrast rises", () => {
    const darkRatio = shadowOpacity("dark", 60) / shadowOpacity("dark", 30);
    const lightRatio = shadowOpacity("light", 60) / shadowOpacity("light", 30);
    expect(darkRatio).toBeGreaterThan(lightRatio);
  });
});

/**
 * Claims that only one palette can make. The shipping palette takes a brand colour and
 * generates its own ramps, so it is the only one that can promise these numbers.
 */
describe("the shipping palette, in particular", () => {
  const theme = buildTheme(linearTheme);

  test("lands the accent on the brand colour in the light mode", () => {
    const { primary } = theme.modes.light.colors;
    const brand = parseOklch("oklch(0.488 0.243 264.376)");
    expect(primary[0]).toBeCloseTo(brand[0], 0);
    expect(primary[1]).toBeCloseTo(brand[1], 0);
  });

  test("keeps the fine hover steps finer than the surface steps", () => {
    const { neutral } = theme.palettes.light;
    const hover = neutral[11][0] - neutral[12][0];
    const surface = neutral[30][0] - neutral[40][0];
    expect(hover).toBeGreaterThan(0);
    expect(hover).toBeLessThan(surface / 5);
  });

  test("lifts the popover further off the page than a veil needs", () => {
    for (const mode of MODES) {
      const { colors } = theme.modes[mode];
      const distance = Math.abs(colors.popover[0] - colors.background[0]);
      expect(
        distance,
        `${mode} popover does not separate from the page`
      ).toBeGreaterThan(1.5);
    }
  });

  test("matches Linear neutral anchors while keeping aify-zero blue", () => {
    expect(theme.modes.light.colors.background[0]).toBeCloseTo(97.94, 2);
    expect(theme.modes.dark.colors.background[0]).toBeCloseTo(5.52, 2);
    const brand = parseOklch("oklch(0.488 0.243 264.376)");
    expect(theme.modes.light.colors.primary[2]).toBeCloseTo(brand[2], 1);
  });

  test("keeps the ring quieter than the button", () => {
    const { ring } = theme.modes.light.colors;
    const { primary } = theme.modes.light.colors;
    expect(ring[1]).toBeLessThan(primary[1]);
  });
});
