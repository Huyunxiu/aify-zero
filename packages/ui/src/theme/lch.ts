/**
 * Color math for the theme pipeline.
 *
 * A color travels as CIE LCH: lightness in L* (0–100), chroma, hue, alpha. L* is the
 * unit the ramps are built on, so the same number means the same lightness on every
 * palette. The stylesheet speaks OKLCH, because that is what the rest of the codebase
 * already writes; `lchToCss` is the only place the two meet.
 */

/** A color: L* 0–100, chroma 0–~132, hue 0–360, alpha 0–1. */
export type Lch = readonly [number, number, number, number];

type Triple = [number, number, number];

type Matrix = readonly [Triple, Triple, Triple];

/** Keep a value inside a range. */
export const clamp = (value: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, value));

/** The two ends of the neutral ramp: pure white and pure black. */
export const WHITE: Lch = [100, 0, 0, 1];
export const BLACK: Lch = [0, 0, 0, 1];

const D50 = [0.3457 / 0.3585, 1, 0.2958 / 0.3585] as const;

const applies = (matrix: Matrix, [x, y, z]: Triple): Triple => [
  matrix[0][0] * x + matrix[0][1] * y + matrix[0][2] * z,
  matrix[1][0] * x + matrix[1][1] * y + matrix[1][2] * z,
  matrix[2][0] * x + matrix[2][1] * y + matrix[2][2] * z,
];

const LINEAR_SRGB_TO_XYZ: Matrix = [
  [0.412_390_799_265_959_34, 0.357_584_339_383_878, 0.180_480_788_401_834_3],
  [0.212_639_005_871_510_27, 0.715_168_678_767_756, 0.072_192_315_360_733_71],
  [0.019_330_818_715_591_82, 0.119_194_779_794_625_98, 0.950_532_152_249_660_7],
];

const XYZ_TO_LINEAR_SRGB: Matrix = [
  [3.240_969_941_904_522_6, -1.537_383_177_570_094, -0.498_610_760_293_003_4],
  [-0.969_243_636_280_879_6, 1.875_967_501_507_720_2, 0.041_555_057_407_175_59],
  [
    0.055_630_079_696_993_66, -0.203_976_958_888_976_52,
    1.056_971_514_242_878_6,
  ],
];

const D65_TO_D50: Matrix = [
  [
    1.047_929_820_840_548_8, 0.022_946_793_341_019_088,
    -0.050_192_229_543_135_57,
  ],
  [0.029_627_815_688_159_344, 0.990_434_484_573_249, -0.017_073_825_029_385_14],
  [
    -0.009_243_058_152_591_178, 0.015_055_144_896_577_895,
    0.751_874_289_958_000_8,
  ],
];

const D50_TO_D65: Matrix = [
  [
    0.955_473_452_704_218_2, -0.023_098_536_874_261_423,
    0.063_259_308_661_021_7,
  ],
  [
    -0.028_369_706_963_208_136, 1.009_995_458_005_822_6,
    0.021_041_398_966_943_008,
  ],
  [
    0.012_314_001_688_319_899, -0.020_507_696_433_477_912,
    1.330_365_936_608_075_3,
  ],
];

const srgbToLinear = (channel: number): number => {
  const magnitude = Math.abs(channel / 255);
  const sign = channel < 0 ? -1 : 1;
  return magnitude < 0.040_45
    ? channel / 255 / 12.92
    : sign * ((magnitude + 0.055) / 1.055) ** 2.4;
};

const linearToSrgb = (channel: number): number => {
  const magnitude = Math.abs(channel);
  const sign = channel < 0 ? -1 : 1;
  return magnitude > 0.003_130_8
    ? sign * (1.055 * magnitude ** (1 / 2.4) - 0.055)
    : 12.92 * channel;
};

const labToXyz = ([lightness, a, b]: Lch): Triple => {
  const epsilon = 216 / 24_389;
  const kappa = 24_389 / 27;
  const fy = (lightness + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;
  return [
    (fx ** 3 > epsilon ? fx ** 3 : (116 * fx - 16) / kappa) * D50[0],
    (lightness > kappa * epsilon
      ? ((lightness + 16) / 116) ** 3
      : lightness / kappa) * D50[1],
    (fz ** 3 > epsilon ? fz ** 3 : (116 * fz - 16) / kappa) * D50[2],
  ];
};

const LAB_EPSILON = 0.008_856_451_679_035_631;
const LAB_KAPPA = 903.296_296_296_296_3;

const toUnit = (value: number, white: number): number => {
  const ratio = value / white;
  return ratio > LAB_EPSILON
    ? Math.cbrt(ratio)
    : (LAB_KAPPA * ratio + 16) / 116;
};

const xyzToLab = ([x, y, z]: Triple): Lch => {
  const fx = toUnit(x, D50[0]);
  const fy = toUnit(y, D50[1]);
  const fz = toUnit(z, D50[2]);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz), 1];
};

/** LCH → polar Lab coordinates. */
export const lchToLab = ([lightness, chroma, hue]: Lch): Lch => [
  lightness,
  chroma * Math.cos((hue * Math.PI) / 180),
  chroma * Math.sin((hue * Math.PI) / 180),
  1,
];

/** Lab → LCH, with a hue in 0–360. */
export const labToLch = ([lightness, a, b]: Lch): Lch => {
  const hue = (Math.atan2(b, a) * 180) / Math.PI;
  return [lightness, Math.hypot(a, b), hue < 0 ? hue + 360 : hue, 1];
};

/** LCH → 0–255 RGB without clamping; out-of-range channels mean "outside sRGB". */
export const lchToRgbUnclamped = (color: Lch): Triple => {
  const linear = applies(
    XYZ_TO_LINEAR_SRGB,
    applies(D50_TO_D65, labToXyz(lchToLab(color)))
  );
  return linear.map((channel) => 255 * linearToSrgb(channel)) as Triple;
};

/** LCH → 0–255 RGB, clamped to sRGB. */
export const lchToRgb = (color: Lch): Triple =>
  lchToRgbUnclamped(color).map((channel) => clamp(channel, 0, 255)) as Triple;

/** True when every channel of `color` fits in sRGB. */
export const isInGamut = (color: Lch, tolerance = 0.4): boolean =>
  lchToRgbUnclamped(color).every(
    (channel) => channel >= -tolerance && channel <= 255 + tolerance
  );

/** `#rrggbb` → LCH. */
export const hexToLch = (hex: string): Lch => {
  const digits = hex.replace("#", "");
  const expanded =
    digits.length === 3
      ? digits.replace(/./g, (digit) => digit + digit)
      : digits;
  const channel = (offset: number): number =>
    Number.parseInt(expanded.slice(offset, offset + 2), 16);
  const linear: Triple = [
    srgbToLinear(channel(0)),
    srgbToLinear(channel(2)),
    srgbToLinear(channel(4)),
  ];
  const xyz = applies(D65_TO_D50, applies(LINEAR_SRGB_TO_XYZ, linear));
  return labToLch(xyzToLab(xyz));
};

const hexByte = (value: number): string => {
  const byte = Math.round(clamp(value, 0, 255))
    .toString(16)
    .padStart(2, "0");
  return byte;
};

/** LCH → `#rrggbb`. */
export const lchToHex = (color: Lch): string => {
  const [r, g, b] = lchToRgb(color);
  return `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`;
};

const OKLAB_FROM_XYZ: Matrix = [
  [0.818_933_010_1, 0.361_866_742_4, -0.128_859_713_7],
  [0.032_984_543_6, 0.929_311_871_5, 0.036_145_638_7],
  [0.048_200_301_8, 0.264_366_269_1, 0.633_851_707],
];

const XYZ_FROM_OKLAB: Matrix = [
  [1.227_013_851_1, -0.557_799_980_7, 0.281_256_149],
  [-0.040_580_178_4, 1.112_256_869_6, -0.071_676_678_7],
  [-0.076_381_284_5, -0.421_481_978_4, 1.586_163_220_4],
];

/** LCH → OKLCH, the unit the stylesheet writes. */
export const lchToOklch = (color: Lch): Triple => {
  const lms = applies(
    OKLAB_FROM_XYZ,
    applies(D50_TO_D65, labToXyz(lchToLab(color)))
  );
  const [l, m, s] = lms.map(Math.cbrt) as Triple;
  const lightness =
    0.210_454_255_3 * l + 0.793_617_785 * m - 0.004_072_046_8 * s;
  const a = 1.977_998_495_1 * l - 2.428_592_205 * m + 0.450_593_709_9 * s;
  const b = 0.025_904_037_1 * l + 0.782_771_766_2 * m - 0.808_675_766 * s;
  const hue = (Math.atan2(b, a) * 180) / Math.PI;
  return [lightness, Math.hypot(a, b), hue < 0 ? hue + 360 : hue];
};

/** OKLCH → LCH. */
export const oklchToLch = (oklch: Triple): Lch => {
  const [lightness, chroma, hue] = oklch;
  const a = chroma * Math.cos((hue * Math.PI) / 180);
  const b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.396_337_777_4 * a + 0.215_803_757_3 * b) ** 3;
  const m = (lightness - 0.105_561_345_8 * a - 0.063_854_172_8 * b) ** 3;
  const s = (lightness - 0.089_484_177_5 * a - 1.291_485_548 * b) ** 3;
  const xyz = applies(XYZ_FROM_OKLAB, [l, m, s]);
  return labToLch(xyzToLab(applies(D65_TO_D50, xyz)));
};

const OKLCH_PATTERN = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/;

/** Read an `oklch(L C H)` declaration, the form the stylesheet uses today. */
export const parseOklch = (value: string): Lch => {
  const match = OKLCH_PATTERN.exec(value.trim());
  if (!match) {
    throw new Error(`not an oklch color: ${value}`);
  }
  const [, lightness, chroma, hue] = match;
  return oklchToLch([Number(lightness), Number(chroma), Number(hue)]);
};

/** Parse either `#rrggbb` or `oklch(L C H)`. */
export const parseColor = (value: string): Lch =>
  value.trim().startsWith("#") ? hexToLch(value) : parseOklch(value);

const round = (value: number, digits: number): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

/** LCH → the `oklch(L C H)` form the stylesheet writes. */
export const lchToCss = (color: Lch): string => {
  const [lightness, chroma, hue] = lchToOklch(color);
  const alpha = color[3] ?? 1;
  const alphaPart =
    alpha === undefined || alpha === 1 ? "" : ` / ${round(alpha, 3)}`;
  // The two ends are exact: at L* 100 or 0 the colour is white or black whatever the
  // chroma says, and the matrix leaves a residue there that would tint them.
  if (lightness >= 99.999) {
    return `oklch(1 0 0${alphaPart})`;
  }
  if (lightness <= 0.001) {
    return `oklch(0 0 0${alphaPart})`;
  }
  const rounded = round(chroma, 4);
  const low = rounded < 0.0002 ? 0 : rounded;
  return `oklch(${round(lightness, 4)} ${low} ${
    low === 0 ? 0 : round(hue, 2)
  }${alphaPart})`;
};

/** Move a color by deltas rather than to absolutes. */
export const adjust = (
  color: Lch,
  delta: Partial<Record<"l" | "c" | "h" | "a", number>>
): Lch => {
  const [lightness, chroma, hue, alpha] = color;
  return [
    clamp(lightness + (delta.l ?? 0), 0, 100),
    clamp(chroma + (delta.c ?? 0), 0, 132),
    clamp(hue + (delta.h ?? 0), 0, 360),
    clamp(alpha + (delta.a ?? 0), 0, 1),
  ];
};

/** Set channels outright; omitted channels keep their value. */
export const adjustTo = (
  color: Lch,
  target: Partial<Record<"l" | "c" | "h" | "a", number>>
): Lch => {
  const [lightness, chroma, hue, alpha] = color;
  return [
    clamp(target.l ?? lightness, 0, 100),
    clamp(target.c ?? chroma, 0, 132),
    clamp(target.h ?? hue, 0, 360),
    clamp(target.a ?? alpha, 0, 1),
  ];
};

/**
 * The soft clamp the APCA contrast formula asks for. It keeps very dark colors from
 * falling into the formula's blind spot.
 */
const SOFT_CLAMP_FLOOR = 0.022;
// The same exponent Linear uses; it is sqrt(2) to three places.
const SOFT_CLAMP_EXPONENT = Math.SQRT2;

const soften = (value: number): number =>
  value >= SOFT_CLAMP_FLOOR
    ? value
    : value + (SOFT_CLAMP_FLOOR - value) ** SOFT_CLAMP_EXPONENT;

/**
 * APCA-style contrast between a text color and a background.
 *
 * The number is on APCA's own scale: 38 is the floor for body text, 20 for large or
 * secondary text. It reads lightness only, so it answers "can this be read", not
 * "does this look right".
 */
export const apcaContrast = (text: Lch, background: Lch): number => {
  const foreground = soften(text[0] / 100);
  const back = soften(background[0] / 100);
  let delta: number;
  if (Math.abs(back - foreground) < 0.0005) {
    delta = 0;
  } else if (back > foreground) {
    delta = (back ** 0.56 - foreground ** 0.57) * 1.14;
  } else {
    delta = (back ** 0.65 - foreground ** 0.62) * 1.14;
  }
  const offset =
    Math.abs(delta) < 0.1 ? 0 : delta > 0 ? delta - 0.027 : delta + 0.027;
  return Math.abs(offset * 100);
};

/** A text color that reads on `background`: near white on dark, near black on light. */
export const getTextColor = ([lightness, chroma, hue]: Lch): Lch => [
  lightness - chroma * 0.075 > 65 ? 0 : 100,
  Math.min(chroma / 2, chroma),
  hue,
  1,
];

/**
 * Blend two colors in linear light, which avoids the gray trough that a blend in LCH
 * produces when the hues disagree.
 */
export const mix = (from: Lch, to: Lch, amount: number): Lch => {
  const start = applies(D50_TO_D65, labToXyz(lchToLab(from)));
  const end = applies(D50_TO_D65, labToXyz(lchToLab(to)));
  const blended: Triple = [
    start[0] * (1 - amount) + end[0] * amount,
    start[1] * (1 - amount) + end[1] * amount,
    start[2] * (1 - amount) + end[2] * amount,
  ];
  const [lightness, chroma, hue] = labToLch(
    xyzToLab(applies(D65_TO_D50, blended))
  );
  return [
    clamp(lightness, 0, 100),
    clamp(chroma, 0, 132),
    clamp(hue, 0, 360),
    clamp((from[3] ?? 1) * (1 - amount) + (to[3] ?? 1) * amount, 0, 1),
  ];
};

/** The largest chroma that still fits in sRGB at this lightness and hue. */
export const maxChromaInGamut = (
  lightness: number,
  hue: number,
  limit = 140
): number => {
  if (isInGamut([lightness, limit, hue, 1])) {
    return limit;
  }
  let low = 0;
  let high = limit;
  for (let step = 0; step < 24; step += 1) {
    const middle = (low + high) / 2;
    if (isInGamut([lightness, middle, hue, 1])) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return low;
};
