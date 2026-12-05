/**
 * Ramps: the ordered color steps every token points at.
 *
 * A ramp has thirty steps with fixed names. Step 10 is the background and step 100 is
 * the foreground; steps 0–9 sit past the background, toward white or black. The same
 * number means the same place on every ramp, so `--border` can point at one step and
 * every colour of the palette agrees about where that is.
 *
 * The density is deliberately uneven: steps 11–20 are about one L* apart, because they
 * carry hover and selection surfaces, while 30–100 are eight L* apart. Spreading them
 * evenly would turn a one-pixel hover into a visible block.
 */

import type { Lch } from "./lch";
import { clamp, lchToLab, labToLch, maxChromaInGamut } from "./lch";

/** Every step a ramp has. */
export const RAMP_STEPS = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 30,
  40, 50, 60, 70, 80, 90, 95, 100,
] as const;

/** A step name. */
export type RampStep = (typeof RAMP_STEPS)[number];

/** A full ramp: one color per step. */
export type Ramp = Readonly<Record<RampStep, Lch>>;

/**
 * How far each step below the background has travelled toward the extreme, as a
 * fraction. Step 10 is the background itself and step 0 is the extreme.
 */
const BELOW_BACKGROUND: Readonly<Record<number, number>> = {
  0: 1,
  1: 0.9,
  2: 0.89,
  3: 0.78,
  4: 0.67,
  5: 0.56,
  6: 0.45,
  7: 0.34,
  8: 0.23,
  9: 0.12,
  10: 0,
};

/**
 * How far each step above the background has travelled toward the foreground. Steps
 * 11–20 move by 1.1% so hover states stay quiet; the rest move by 11%.
 */
const ABOVE_BACKGROUND: Readonly<Record<number, number>> = {
  11: 0.011,
  12: 0.022,
  13: 0.033,
  14: 0.044,
  15: 0.055,
  16: 0.066,
  17: 0.077,
  18: 0.088,
  19: 0.099,
  20: 0.11,
  30: 0.22,
  40: 0.33,
  50: 0.44,
  60: 0.55,
  70: 0.66,
  80: 0.77,
  90: 0.88,
  95: 0.935,
  100: 1,
};

/**
 * How much chroma each step keeps, as a fraction of the ramp's chroma. A ramp peaks in
 * the middle: the light end would wash out and the dark end would turn muddy at full
 * chroma.
 */
const CHROMA_PROFILE: Readonly<Record<number, number>> = {
  0: 0,
  1: 0,
  2: 0.01,
  3: 0.02,
  4: 0.03,
  5: 0.04,
  6: 0.05,
  7: 0.06,
  8: 0.07,
  9: 0.08,
  10: 0.09,
  11: 0.1,
  12: 0.12,
  13: 0.14,
  14: 0.16,
  15: 0.18,
  16: 0.2,
  17: 0.22,
  18: 0.24,
  19: 0.26,
  20: 0.28,
  30: 0.5,
  40: 0.68,
  50: 0.82,
  60: 0.93,
  70: 1,
  80: 0.95,
  90: 0.8,
  95: 0.62,
  100: 0.3,
};

/**
 * How much a contrast setting stretches surface and border steps (`step <= 20`).
 *
 * Follows Linear's `o` curve normalized at 30: linear from 0 to 30 (collapsing onto
 * background at 0), then compressed to 25% above 30. The ends — step 0 and step 100 —
 * never move.
 */
export const contrastFactor = (contrast: number): number => {
  const value = clamp(contrast, 0, 100);
  return (Math.min(value, 30) + Math.max(value - 30, 0) * 0.25) / 30;
};

/**
 * How much a contrast setting stretches text steps (`step >= 30`).
 *
 * Text keeps readable separation even when surface contrast drops to 0, while still
 * moving gently with the slider and staying 1.0 at the default contrast 30.
 */
export const textContrastFactor = (contrast: number): number => {
  const value = clamp(contrast, 0, 100);
  return value <= 30
    ? 0.92 + (value / 30) * 0.08
    : 1 + ((value - 30) / 70) * 0.12;
};

const scaleAmount = (amount: number, factor: number): number =>
  amount === 0 || amount === 1 ? amount : clamp(amount * factor, 0, 1);

/**
 * Read a step from one of the density tables.
 *
 * The tables are keyed by number, so TypeScript cannot prove a step is present. It
 * always is — `RAMP_STEPS` is their key set — and a miss here would silently move a
 * colour, so it throws instead.
 */
const at = (
  table: Readonly<Record<number, number>>,
  step: RampStep,
  tableName: string
): number => {
  const value = table[step];
  if (value === undefined) {
    throw new Error(`${tableName} has no entry for step ${step}`);
  }
  return value;
};

/**
 * Build the neutral ramp from the three colors that define it.
 *
 * The hue comes from the background and never changes, so a tinted background gives a
 * tinted interface rather than a gray one with a colored page. Chroma falls off toward
 * the foreground, which is usually neutral.
 */
export const buildNeutralRamp = ({
  background,
  foreground,
  extreme,
  contrast = 30,
}: {
  background: Lch;
  foreground: Lch;
  extreme: Lch;
  contrast?: number;
}): Ramp => {
  const surfaceFactor = contrastFactor(contrast);
  const textFactor = textContrastFactor(contrast);
  const [, belowChroma, hue] = background;
  const [, foregroundChroma] = foreground;

  const steps = RAMP_STEPS.map((step): Lch => {
    const below = BELOW_BACKGROUND[step];
    if (below !== undefined) {
      const amount = scaleAmount(below, surfaceFactor);
      const lightness = background[0] * (1 - amount) + extreme[0] * amount;
      const chroma = belowChroma * (1 - amount);
      return [lightness, chroma, hue, 1];
    }
    const factor = step <= 20 ? surfaceFactor : textFactor;
    const amount = scaleAmount(
      at(ABOVE_BACKGROUND, step, "ABOVE_BACKGROUND"),
      factor
    );
    const lightness = background[0] + (foreground[0] - background[0]) * amount;
    const chroma = belowChroma + (foregroundChroma - belowChroma) * amount;
    return [lightness, chroma, hue, 1];
  });

  return Object.fromEntries(
    RAMP_STEPS.map((step, index) => [step, steps[index]])
  ) as Record<RampStep, Lch>;
};

/**
 * Build a ramp for one color of a known hue.
 *
 * It borrows the neutral ramp's lightness, so a red step and a gray step with the same
 * name carry the same weight. Chroma peaks in the middle and is pulled back into sRGB
 * rather than clipped, because clipping a channel shifts the hue.
 */
export const buildHueRamp = ({
  hue,
  chroma,
  lightness,
  contrast = 30,
  normalizeAt = 70,
}: {
  hue: number;
  chroma: number;
  lightness: Readonly<Record<RampStep, number>>;
  contrast?: number;
  /** The step whose chroma is exactly `chroma`; the rest scale around it. */
  normalizeAt?: RampStep;
}): Ramp => {
  const factor = 1 + ((clamp(contrast, 0, 100) - 30) / 70) * 0.15;
  const normalizer = at(CHROMA_PROFILE, normalizeAt, "CHROMA_PROFILE") || 1;
  return Object.fromEntries(
    RAMP_STEPS.map((step) => {
      const distance = clamp(lightness[step], 0, 100);
      const wanted =
        (chroma / normalizer) *
        at(CHROMA_PROFILE, step, "CHROMA_PROFILE") *
        factor;
      const usable = wanted <= 0 ? 0 : maxChromaInGamut(distance, hue, wanted);
      return [step, [distance, usable, hue, 1] as Lch];
    })
  ) as Record<RampStep, Lch>;
};

/** The lightness of every step, so another ramp can share it. */
export const lightnessOf = (ramp: Ramp): Readonly<Record<RampStep, number>> =>
  Object.fromEntries(RAMP_STEPS.map((step) => [step, ramp[step][0]])) as Record<
    RampStep,
    number
  >;

/**
 * Interpolate a ramp through a list of known colors, for a palette that arrives with
 * its own steps instead of being generated.
 */
export const rampThrough = (
  anchors: readonly (readonly [number, Lch])[]
): Ramp => {
  const sorted = anchors.toSorted(([left], [right]) => left - right);
  const [first] = sorted;
  const last = sorted.at(-1);
  if (!(first && last)) {
    throw new Error("rampThrough needs at least one anchor");
  }
  return Object.fromEntries(
    RAMP_STEPS.map((step) => {
      const before =
        sorted.toReversed().find(([anchor]) => anchor <= step) ?? first;
      const after = sorted.find(([anchor]) => anchor >= step) ?? last;
      if (!before) {
        return [step, first[1]];
      }
      if (!after) {
        return [step, last[1]];
      }
      if (before[0] === after[0]) {
        return [step, before[1]];
      }
      const amount = (step - before[0]) / (after[0] - before[0]);
      const mixed = mixLab(before[1], after[1], amount);
      return [step, mixed];
    })
  ) as Record<RampStep, Lch>;
};

/** Linear interpolation in Lab, the one case where the hue may travel. */
const mixLab = (from: Lch, to: Lch, amount: number): Lch => {
  const start = lchToLab(from);
  const end = lchToLab(to);
  return labToLch([
    start[0] + (end[0] - start[0]) * amount,
    start[1] + (end[1] - start[1]) * amount,
    start[2] + (end[2] - start[2]) * amount,
    1,
  ]);
};
