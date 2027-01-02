/**
 * Pure TypeScript ISO/IEC 18004 QR Code matrix encoder (Byte mode, ECC Level M).
 *
 * Zero external dependencies; supports Versions 1..15 (up to 412 UTF-8 bytes),
 * covering pairing deep links and Sign-in Links deterministically in both
 * browser and SSR/test environments.
 */

interface VersionSpec {
  readonly version: number;
  readonly totalCodewords: number;
  readonly ecCodewordsPerBlock: number;
  readonly blocksGroup1: number;
  readonly dataCodewordsGroup1: number;
  readonly blocksGroup2: number;
  readonly dataCodewordsGroup2: number;
}

// ISO/IEC 18004 Table 9 for Error Correction Level M (Versions 1..15).
const VERSION_SPECS_M: readonly VersionSpec[] = [
  {
    version: 1,
    totalCodewords: 26,
    ecCodewordsPerBlock: 10,
    blocksGroup1: 1,
    dataCodewordsGroup1: 16,
    blocksGroup2: 0,
    dataCodewordsGroup2: 0,
  },
  {
    version: 2,
    totalCodewords: 44,
    ecCodewordsPerBlock: 16,
    blocksGroup1: 1,
    dataCodewordsGroup1: 28,
    blocksGroup2: 0,
    dataCodewordsGroup2: 0,
  },
  {
    version: 3,
    totalCodewords: 70,
    ecCodewordsPerBlock: 26,
    blocksGroup1: 1,
    dataCodewordsGroup1: 44,
    blocksGroup2: 0,
    dataCodewordsGroup2: 0,
  },
  {
    version: 4,
    totalCodewords: 100,
    ecCodewordsPerBlock: 18,
    blocksGroup1: 2,
    dataCodewordsGroup1: 32,
    blocksGroup2: 0,
    dataCodewordsGroup2: 0,
  },
  {
    version: 5,
    totalCodewords: 134,
    ecCodewordsPerBlock: 24,
    blocksGroup1: 2,
    dataCodewordsGroup1: 43,
    blocksGroup2: 0,
    dataCodewordsGroup2: 0,
  },
  {
    version: 6,
    totalCodewords: 172,
    ecCodewordsPerBlock: 16,
    blocksGroup1: 4,
    dataCodewordsGroup1: 27,
    blocksGroup2: 0,
    dataCodewordsGroup2: 0,
  },
  {
    version: 7,
    totalCodewords: 196,
    ecCodewordsPerBlock: 18,
    blocksGroup1: 4,
    dataCodewordsGroup1: 31,
    blocksGroup2: 0,
    dataCodewordsGroup2: 0,
  },
  {
    version: 8,
    totalCodewords: 242,
    ecCodewordsPerBlock: 22,
    blocksGroup1: 2,
    dataCodewordsGroup1: 38,
    blocksGroup2: 2,
    dataCodewordsGroup2: 39,
  },
  {
    version: 9,
    totalCodewords: 292,
    ecCodewordsPerBlock: 22,
    blocksGroup1: 3,
    dataCodewordsGroup1: 36,
    blocksGroup2: 2,
    dataCodewordsGroup2: 37,
  },
  {
    version: 10,
    totalCodewords: 346,
    ecCodewordsPerBlock: 26,
    blocksGroup1: 4,
    dataCodewordsGroup1: 43,
    blocksGroup2: 1,
    dataCodewordsGroup2: 44,
  },
  {
    version: 11,
    totalCodewords: 404,
    ecCodewordsPerBlock: 30,
    blocksGroup1: 1,
    dataCodewordsGroup1: 50,
    blocksGroup2: 4,
    dataCodewordsGroup2: 51,
  },
  {
    version: 12,
    totalCodewords: 466,
    ecCodewordsPerBlock: 22,
    blocksGroup1: 6,
    dataCodewordsGroup1: 36,
    blocksGroup2: 2,
    dataCodewordsGroup2: 37,
  },
  {
    version: 13,
    totalCodewords: 532,
    ecCodewordsPerBlock: 22,
    blocksGroup1: 8,
    dataCodewordsGroup1: 37,
    blocksGroup2: 1,
    dataCodewordsGroup2: 38,
  },
  {
    version: 14,
    totalCodewords: 581,
    ecCodewordsPerBlock: 24,
    blocksGroup1: 4,
    dataCodewordsGroup1: 40,
    blocksGroup2: 5,
    dataCodewordsGroup2: 41,
  },
  {
    version: 15,
    totalCodewords: 655,
    ecCodewordsPerBlock: 24,
    blocksGroup1: 5,
    dataCodewordsGroup1: 41,
    blocksGroup2: 5,
    dataCodewordsGroup2: 42,
  },
];

const ALIGNMENT_POSITIONS: Readonly<Record<number, readonly number[]>> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
  11: [6, 30, 54],
  12: [6, 32, 58],
  13: [6, 34, 62],
  14: [6, 26, 46, 66],
  15: [6, 26, 48, 70],
};

// GF(256) lookup tables for primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let value = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = value;
    GF_LOG[value] = i;
    value <<= 1;
    if (value >= 256) {
      value ^= 0x1_1d;
    }
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) {
    return 0;
  }
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] = (next[j] ?? 0) ^ poly[j]!;
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const msg = new Uint8Array(data.length + ecCount);
  msg.set(data, 0);
  for (let i = 0; i < data.length; i++) {
    const coef = msg[i]!;
    if (coef !== 0) {
      for (let j = 1; j < gen.length; j++) {
        msg[i + j] = (msg[i + j] ?? 0) ^ gfMul(gen[j]!, coef);
      }
    }
  }
  return msg.subarray(data.length);
}

function totalDataCapacity(spec: VersionSpec): number {
  return (
    spec.blocksGroup1 * spec.dataCodewordsGroup1 +
    spec.blocksGroup2 * spec.dataCodewordsGroup2
  );
}

function pickVersion(byteLength: number): VersionSpec {
  for (const spec of VERSION_SPECS_M) {
    const countBits = spec.version <= 9 ? 8 : 16;
    const neededBits = 4 + countBits + byteLength * 8;
    if (neededBits <= totalDataCapacity(spec) * 8) {
      return spec;
    }
  }
  throw new Error("QR code payload exceeds supported Version 15 capacity.");
}

function encodeDataCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const capacityBytes = totalDataCapacity(spec);
  const bits: number[] = [];
  const pushBits = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i--) {
      bits.push((value >>> i) & 1);
    }
  };

  // Byte mode indicator (0100) + character count indicator.
  pushBits(0b0100, 4);
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16);
  for (const byte of bytes) {
    pushBits(byte, 8);
  }

  // Terminator (up to 4 zero bits) + zero-pad to byte boundary.
  const capacityBits = capacityBytes * 8;
  const terminatorLen = Math.min(4, capacityBits - bits.length);
  pushBits(0, terminatorLen);
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const out = new Uint8Array(capacityBytes);
  let outIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b++) {
      byte = (byte << 1) | bits[i + b]!;
    }
    out[outIdx++] = byte;
  }

  // Alternating pad codewords 0xEC, 0x11.
  let padToggle = 0;
  while (outIdx < capacityBytes) {
    out[outIdx++] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
  }

  return out;
}

function interleaveCodewords(data: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;

  for (let i = 0; i < spec.blocksGroup1; i++) {
    const block = data.subarray(offset, offset + spec.dataCodewordsGroup1);
    offset += spec.dataCodewordsGroup1;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, spec.ecCodewordsPerBlock));
  }
  for (let i = 0; i < spec.blocksGroup2; i++) {
    const block = data.subarray(offset, offset + spec.dataCodewordsGroup2);
    offset += spec.dataCodewordsGroup2;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, spec.ecCodewordsPerBlock));
  }

  const result = new Uint8Array(spec.totalCodewords);
  let idx = 0;
  const maxDataLen = Math.max(
    spec.dataCodewordsGroup1,
    spec.dataCodewordsGroup2
  );
  for (let col = 0; col < maxDataLen; col++) {
    for (const block of dataBlocks) {
      if (col < block.length) {
        result[idx++] = block[col]!;
      }
    }
  }
  for (let col = 0; col < spec.ecCodewordsPerBlock; col++) {
    for (const block of ecBlocks) {
      result[idx++] = block[col]!;
    }
  }
  return result;
}

function computeFormatBits(mask: number): number {
  // Error correction level M = 00
  const data = (0b00 << 3) | mask;
  let rem = data << 10;
  const poly = 0b101_0011_0111;
  for (let i = 14; i >= 10; i--) {
    if (((rem >>> i) & 1) !== 0) {
      rem ^= poly << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0b101_0100_0001_0010;
}

function computeVersionBits(version: number): number {
  let rem = version << 12;
  const poly = 0b1_1111_0010_0101;
  for (let i = 17; i >= 12; i--) {
    if (((rem >>> i) & 1) !== 0) {
      rem ^= poly << (i - 12);
    }
  }
  return (version << 12) | rem;
}

function maskMatches(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0: {
      return (row + col) % 2 === 0;
    }
    case 1: {
      return row % 2 === 0;
    }
    case 2: {
      return col % 3 === 0;
    }
    case 3: {
      return (row + col) % 3 === 0;
    }
    case 4: {
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    }
    case 5: {
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    }
    case 6: {
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    }
    default: {
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    }
  }
}

function penaltyScore(grid: boolean[][]): number {
  const size = grid.length;
  let score = 0;

  // Rule 1: adjacent modules in row/column of same color
  for (let r = 0; r < size; r++) {
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      if (grid[r]![c] === grid[r]![c - 1]) {
        runLen++;
      } else {
        if (runLen >= 5) {
          score += 3 + (runLen - 5);
        }
        runLen = 1;
      }
    }
    if (runLen >= 5) {
      score += 3 + (runLen - 5);
    }
  }
  for (let c = 0; c < size; c++) {
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      if (grid[r]![c] === grid[r - 1]![c]) {
        runLen++;
      } else {
        if (runLen >= 5) {
          score += 3 + (runLen - 5);
        }
        runLen = 1;
      }
    }
    if (runLen >= 5) {
      score += 3 + (runLen - 5);
    }
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r]![c];
      if (
        v === grid[r]![c + 1] &&
        v === grid[r + 1]![c] &&
        v === grid[r + 1]![c + 1]
      ) {
        score += 3;
      }
    }
  }

  return score;
}

export interface QrMatrix {
  readonly version: number;
  readonly size: number;
  readonly modules: readonly (readonly boolean[])[];
}

/** Encode a UTF-8 string into a standard ISO/IEC 18004 QR Code boolean module grid. */
export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const spec = pickVersion(bytes.length);
  const size = 17 + spec.version * 4;
  const data = encodeDataCodewords(bytes, spec);
  const codewords = interleaveCodewords(data, spec);

  const isFunction: boolean[][] = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false)
  );
  const base: boolean[][] = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false)
  );

  const setFn = (r: number, c: number, dark: boolean): void => {
    if (r < 0 || c < 0 || r >= size || c >= size) {
      return;
    }
    isFunction[r]![c] = true;
    base[r]![c] = dark;
  };

  const drawFinder = (top: number, left: number): void => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) {
          continue;
        }
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark =
          inOuter &&
          (dr === 0 ||
            dr === 6 ||
            dc === 0 ||
            dc === 6 ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFn(r, c, dark);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Alignment patterns (skip only the 3 finder+separator corners; centers on
  // row 6 or col 6 in Version >= 7 intentionally share timing-line modules).
  const align = ALIGNMENT_POSITIONS[spec.version] ?? [];
  for (const ar of align) {
    for (const ac of align) {
      const overlapsFinder =
        (ar <= 8 && ac <= 8) ||
        (ar <= 8 && ac >= size - 9) ||
        (ar >= size - 9 && ac <= 8);
      if (overlapsFinder) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark =
            Math.max(Math.abs(dr), Math.abs(dc)) === 2 ||
            (dr === 0 && dc === 0);
          setFn(ar + dr, ac + dc, dark);
        }
      }
    }
  }

  // Reserve format info areas & dark module
  for (let i = 0; i <= 8; i++) {
    if (!isFunction[8]![i]) {
      setFn(8, i, false);
    }
    if (!isFunction[i]![8]) {
      setFn(i, 8, false);
    }
  }
  for (let i = size - 8; i < size; i++) {
    setFn(8, i, false);
    setFn(i, 8, false);
  }
  setFn(size - 8, 8, true);

  // Version info areas (Version >= 7)
  if (spec.version >= 7) {
    const vBits = computeVersionBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const dark = ((vBits >>> i) & 1) === 1;
      const r = Math.floor(i / 3);
      const c = size - 11 + (i % 3);
      setFn(r, c, dark);
      setFn(c, r, dark);
    }
  }

  // Place data bits in upward/downward zigzag columns
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) {
      right = 5;
    }
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const col = right - dx;
        if (isFunction[row]![col]) {
          continue;
        }
        let dark = false;
        if (bitIdx < totalBits) {
          const byte = codewords[bitIdx >>> 3]!;
          dark = ((byte >>> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx++;
        }
        base[row]![col] = dark;
      }
    }
  }

  const writeFormat = (grid: boolean[][], mask: number): void => {
    const bits = computeFormatBits(mask);
    // First copy around top-left finder (bit 14 MSB at (8,0) down to bit 0 LSB at (0,8)).
    for (let i = 0; i <= 5; i++) {
      grid[i]![8] = ((bits >>> i) & 1) === 1;
    }
    grid[7]![8] = ((bits >>> 6) & 1) === 1;
    grid[8]![8] = ((bits >>> 7) & 1) === 1;
    grid[8]![7] = ((bits >>> 8) & 1) === 1;
    for (let i = 9; i < 15; i++) {
      grid[8]![14 - i] = ((bits >>> i) & 1) === 1;
    }
    // Second copy along top-right (bits 0..7) and bottom-left (bits 8..14), preserving dark module.
    for (let i = 0; i < 8; i++) {
      grid[8]![size - 1 - i] = ((bits >>> i) & 1) === 1;
    }
    for (let i = 8; i < 15; i++) {
      grid[size - 15 + i]![8] = ((bits >>> i) & 1) === 1;
    }
    grid[size - 8]![8] = true;
  };

  let bestScore = Number.POSITIVE_INFINITY;
  let bestGrid: boolean[][] = base;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.map((row, r) =>
      row.map((val, c) =>
        isFunction[r]![c] ? val : maskMatches(mask, r, c) ? !val : val
      )
    );
    writeFormat(candidate, mask);
    const score = penaltyScore(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestGrid = candidate;
    }
  }

  return {
    version: spec.version,
    size,
    modules: bestGrid,
  };
}
