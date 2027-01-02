import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { QrCode } from "../src/components/qr-code";
import { encodeQrMatrix } from "../src/lib/qr-matrix";
import type { QrMatrix } from "../src/lib/qr-matrix";

const ALIGNMENT_CENTERS: Readonly<Record<number, readonly number[]>> = {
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

interface LevelMSpec {
  readonly ecPerBlock: number;
  readonly g1Blocks: number;
  readonly g1Data: number;
  readonly g2Blocks: number;
  readonly g2Data: number;
}

const LEVEL_M_SPECS: Readonly<Record<number, LevelMSpec>> = {
  1: { ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0 },
  2: { ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0 },
  3: { ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0 },
  4: { ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0 },
  5: { ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0 },
  6: { ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0 },
  7: { ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0 },
  8: { ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39 },
  9: { ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37 },
  10: { ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44 },
  11: { ecPerBlock: 30, g1Blocks: 1, g1Data: 50, g2Blocks: 4, g2Data: 51 },
  12: { ecPerBlock: 22, g1Blocks: 6, g1Data: 36, g2Blocks: 2, g2Data: 37 },
  13: { ecPerBlock: 22, g1Blocks: 8, g1Data: 37, g2Blocks: 1, g2Data: 38 },
  14: { ecPerBlock: 24, g1Blocks: 4, g1Data: 40, g2Blocks: 5, g2Data: 41 },
  15: { ecPerBlock: 24, g1Blocks: 5, g1Data: 41, g2Blocks: 5, g2Data: 42 },
};

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let v = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = v;
    GF_LOG[v] = i;
    v <<= 1;
    if (v >= 256) {
      v ^= 0x1_1d;
    }
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: {
      return (r + c) % 2 === 0;
    }
    case 1: {
      return r % 2 === 0;
    }
    case 2: {
      return c % 3 === 0;
    }
    case 3: {
      return (r + c) % 3 === 0;
    }
    case 4: {
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    }
    case 5: {
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    }
    case 6: {
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    }
    default: {
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    }
  }
}

/**
 * Independent ISO/IEC 18004 decoder that verifies format copies, version bits,
 * alignment patterns, Reed-Solomon zero syndromes, and Byte-mode UTF-8 payload.
 */
function decodeQrMatrix(qr: QrMatrix): {
  readonly text: string;
  readonly version: number;
  readonly formatCopiesMatch: boolean;
  readonly versionCopiesMatch: boolean;
  readonly alignmentPatternsValid: boolean;
  readonly syndromesAllZero: boolean;
} {
  const { size, version, modules } = qr;
  const spec = LEVEL_M_SPECS[version];
  if (spec === undefined) {
    throw new Error(`Unsupported version ${String(version)}`);
  }

  // Read both copies of the 15-bit format string and unmask with 0x5412.
  let fmt1 = 0;
  for (let i = 0; i <= 5; i++) {
    if (modules[i]![8]) {
      fmt1 |= 1 << i;
    }
  }
  if (modules[7]![8]) {
    fmt1 |= 1 << 6;
  }
  if (modules[8]![8]) {
    fmt1 |= 1 << 7;
  }
  if (modules[8]![7]) {
    fmt1 |= 1 << 8;
  }
  for (let i = 9; i < 15; i++) {
    if (modules[8]![14 - i]) {
      fmt1 |= 1 << i;
    }
  }

  let fmt2 = 0;
  for (let i = 0; i < 8; i++) {
    if (modules[8]![size - 1 - i]) {
      fmt2 |= 1 << i;
    }
  }
  for (let i = 8; i < 15; i++) {
    if (modules[size - 15 + i]![8]) {
      fmt2 |= 1 << i;
    }
  }

  const unmaskedFmt = fmt1 ^ 0b101_0100_0001_0010;
  const ecLevelBits = (unmaskedFmt >>> 13) & 0b11;
  const mask = (unmaskedFmt >>> 10) & 0b111;
  if (ecLevelBits !== 0b00) {
    throw new Error(`Expected ECC Level M (00), got ${String(ecLevelBits)}`);
  }

  // Verify version info blocks for Version >= 7.
  let versionCopiesMatch = true;
  if (version >= 7) {
    let v1 = 0;
    let v2 = 0;
    for (let i = 0; i < 18; i++) {
      const r = Math.floor(i / 3);
      const c = size - 11 + (i % 3);
      if (modules[r]![c]) {
        v1 |= 1 << i;
      }
      if (modules[c]![r]) {
        v2 |= 1 << i;
      }
    }
    versionCopiesMatch = v1 === v2 && v1 >>> 12 === version;
  }

  // Build function-module map and verify every alignment pattern including row/col 6.
  const isFn: boolean[][] = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false)
  );
  const markRect = (r0: number, c0: number, r1: number, c1: number): void => {
    for (let r = Math.max(0, r0); r <= Math.min(size - 1, r1); r++) {
      for (let c = Math.max(0, c0); c <= Math.min(size - 1, c1); c++) {
        isFn[r]![c] = true;
      }
    }
  };
  markRect(0, 0, 8, 8);
  markRect(0, size - 8, 8, size - 1);
  markRect(size - 8, 0, size - 1, 8);
  for (let i = 0; i < size; i++) {
    isFn[6]![i] = true;
    isFn[i]![6] = true;
  }
  if (version >= 7) {
    markRect(0, size - 11, 5, size - 9);
    markRect(size - 11, 0, size - 9, 5);
  }

  let alignmentPatternsValid = true;
  const centers = ALIGNMENT_CENTERS[version] ?? [];
  for (const ar of centers) {
    for (const ac of centers) {
      const overlapsFinder =
        (ar <= 8 && ac <= 8) ||
        (ar <= 8 && ac >= size - 9) ||
        (ar >= size - 9 && ac <= 8);
      if (overlapsFinder) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const expected =
            Math.max(Math.abs(dr), Math.abs(dc)) === 2 ||
            (dr === 0 && dc === 0);
          if (modules[ar + dr]![ac + dc] !== expected) {
            alignmentPatternsValid = false;
          }
          isFn[ar + dr]![ac + dc] = true;
        }
      }
    }
  }

  // Extract raw unmasked data + EC codewords in zigzag order.
  const totalCodewords =
    spec.g1Blocks * (spec.g1Data + spec.ecPerBlock) +
    spec.g2Blocks * (spec.g2Data + spec.ecPerBlock);
  const rawBits: number[] = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) {
      right = 5;
    }
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const col = right - dx;
        if (isFn[row]![col]) {
          continue;
        }
        const dark = modules[row]![col]! !== maskBit(mask, row, col);
        rawBits.push(dark ? 1 : 0);
      }
    }
  }

  const codewords = new Uint8Array(totalCodewords);
  for (let i = 0; i < totalCodewords; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) {
      byte = (byte << 1) | (rawBits[i * 8 + b] ?? 0);
    }
    codewords[i] = byte;
  }

  // De-interleave data and EC blocks.
  const totalBlocks = spec.g1Blocks + spec.g2Blocks;
  const dataBlocks = Array.from(
    { length: totalBlocks },
    (_, i) => new Uint8Array(i < spec.g1Blocks ? spec.g1Data : spec.g2Data)
  );
  const ecBlocks = Array.from(
    { length: totalBlocks },
    () => new Uint8Array(spec.ecPerBlock)
  );

  let idx = 0;
  const maxData = Math.max(spec.g1Data, spec.g2Data);
  for (let col = 0; col < maxData; col++) {
    for (const block of dataBlocks) {
      if (col < block.length) {
        block[col] = codewords[idx++]!;
      }
    }
  }
  for (let col = 0; col < spec.ecPerBlock; col++) {
    for (const block of ecBlocks) {
      block[col] = codewords[idx++]!;
    }
  }

  // Evaluate Reed-Solomon syndromes at alpha^0 .. alpha^(ecPerBlock - 1) for every block.
  let syndromesAllZero = true;
  for (let b = 0; b < totalBlocks; b++) {
    const full = new Uint8Array(dataBlocks[b]!.length + spec.ecPerBlock);
    full.set(dataBlocks[b]!, 0);
    full.set(ecBlocks[b]!, dataBlocks[b]!.length);
    for (let root = 0; root < spec.ecPerBlock; root++) {
      const x = GF_EXP[root]!;
      let acc = 0;
      for (const coef of full) {
        acc = gfMul(acc, x) ^ coef;
      }
      if (acc !== 0) {
        syndromesAllZero = false;
      }
    }
  }

  // Reassemble data bitstream and decode Byte-mode UTF-8 payload.
  const dataBits: number[] = [];
  for (const block of dataBlocks) {
    for (const byte of block) {
      for (let shift = 7; shift >= 0; shift--) {
        dataBits.push((byte >>> shift) & 1);
      }
    }
  }
  const readBits = (pos: { cursor: number }, count: number): number => {
    let val = 0;
    for (let i = 0; i < count; i++) {
      val = (val << 1) | (dataBits[pos.cursor++] ?? 0);
    }
    return val;
  };
  const pos = { cursor: 0 };
  const mode = readBits(pos, 4);
  if (mode !== 0b0100) {
    throw new Error(`Expected Byte mode (0100), got ${String(mode)}`);
  }
  const charCount = readBits(pos, version <= 9 ? 8 : 16);
  const payload = new Uint8Array(charCount);
  for (let i = 0; i < charCount; i++) {
    payload[i] = readBits(pos, 8);
  }

  return {
    text: new TextDecoder().decode(payload),
    version,
    formatCopiesMatch: fmt1 === fmt2,
    versionCopiesMatch,
    alignmentPatternsValid,
    syndromesAllZero,
  };
}

describe("pure-TS QR matrix encoder and QrCode component", () => {
  test("round-trips Version < 7, Version >= 7 pairing deep links, and Version 15 payloads through an independent ISO/IEC 18004 decoder", () => {
    const shortInput = "https://aify.local";
    const pairingDeepLink =
      "aify://pair?origin=https%3A%2F%2Fbrain.tailnet-demo.ts.net%3A18086&code=aify-pair-0123456789abcdef0123456789&brainId=aify_br_ABCDEFGHIJKLMNOPQRSTUVWX&name=Studio+Workstation+Pro+Max";
    const v15Input = `aify://pair?origin=https%3A%2F%2Fbrain.example.com&pad=${"x".repeat(345)}`;

    const shortDecoded = decodeQrMatrix(encodeQrMatrix(shortInput));
    const deepDecoded = decodeQrMatrix(encodeQrMatrix(pairingDeepLink));
    const v15Decoded = decodeQrMatrix(encodeQrMatrix(v15Input));

    expect({
      short: {
        text: shortDecoded.text,
        belowV7: shortDecoded.version < 7,
        formatCopiesMatch: shortDecoded.formatCopiesMatch,
        alignmentPatternsValid: shortDecoded.alignmentPatternsValid,
        syndromesAllZero: shortDecoded.syndromesAllZero,
      },
      deep: {
        text: deepDecoded.text,
        atLeastV7: deepDecoded.version >= 7,
        formatCopiesMatch: deepDecoded.formatCopiesMatch,
        versionCopiesMatch: deepDecoded.versionCopiesMatch,
        alignmentPatternsValid: deepDecoded.alignmentPatternsValid,
        syndromesAllZero: deepDecoded.syndromesAllZero,
      },
      v15: {
        text: v15Decoded.text,
        version: v15Decoded.version,
        formatCopiesMatch: v15Decoded.formatCopiesMatch,
        versionCopiesMatch: v15Decoded.versionCopiesMatch,
        alignmentPatternsValid: v15Decoded.alignmentPatternsValid,
        syndromesAllZero: v15Decoded.syndromesAllZero,
      },
    }).toStrictEqual({
      short: {
        text: shortInput,
        belowV7: true,
        formatCopiesMatch: true,
        alignmentPatternsValid: true,
        syndromesAllZero: true,
      },
      deep: {
        text: pairingDeepLink,
        atLeastV7: true,
        formatCopiesMatch: true,
        versionCopiesMatch: true,
        alignmentPatternsValid: true,
        syndromesAllZero: true,
      },
      v15: {
        text: v15Input,
        version: 15,
        formatCopiesMatch: true,
        versionCopiesMatch: true,
        alignmentPatternsValid: true,
        syndromesAllZero: true,
      },
    });
  });

  test("QrCode uses a 4-module quiet zone and renders an honest fallback on capacity overflow", () => {
    const normalMatrix = encodeQrMatrix("https://aify.local");
    const normalHtml = renderToStaticMarkup(
      createElement(QrCode, {
        value: "https://aify.local",
        label: "Pairing QR",
      })
    );
    const overflowHtml = renderToStaticMarkup(
      createElement(QrCode, {
        value: `aify://pair?name=${"a".repeat(500)}`,
        label: "Pairing QR",
        overflowMessage: "Too long for QR",
      })
    );

    const expectedViewBox = `viewBox="0 0 ${String(normalMatrix.size + 8)} ${String(normalMatrix.size + 8)}"`;
    expect({
      hasFourModuleQuietZone: normalHtml.includes(expectedViewBox),
      overflowHasOutput: overflowHtml.includes("<output"),
      overflowHasMessage: overflowHtml.includes("Too long for QR"),
      overflowHasSvg: overflowHtml.includes("<svg"),
    }).toStrictEqual({
      hasFourModuleQuietZone: true,
      overflowHasOutput: true,
      overflowHasMessage: true,
      overflowHasSvg: false,
    });
  });
});
