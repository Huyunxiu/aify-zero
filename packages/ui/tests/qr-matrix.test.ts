import { describe, expect, test } from "vitest";

import { encodeQrMatrix } from "../src/lib/qr-matrix";

describe("pure-TS QR matrix encoder", () => {
  test("encodes short and pairing deep-link payloads into valid ISO/IEC 18004 matrices", () => {
    const shortQr = encodeQrMatrix("https://aify.local");
    const finderOuterRingOk = Array.from({ length: 7 }, (_, i) =>
      Boolean(
        shortQr.modules[0]?.[i] &&
        shortQr.modules[6]?.[i] &&
        shortQr.modules[i]?.[0] &&
        shortQr.modules[i]?.[6]
      )
    ).every(Boolean);

    // Long pairing deep link (triggers Version >= 7 version info encoding).
    const longDeepLink =
      "aify://pair?origin=https%3A%2F%2Fbrain.tailnet-demo.ts.net%3A18086&code=aify-pair-0123456789abcdef0123456789&brainId=aify_br_ABCDEFGHIJKLMNOPQRSTUVWX&name=Studio+Workstation+Pro+Max";
    const longQr = encodeQrMatrix(longDeepLink);

    expect({
      shortVersionValid: shortQr.version >= 1,
      shortSizeMatches: shortQr.size === 17 + shortQr.version * 4,
      shortRowsMatch: shortQr.modules.length === shortQr.size,
      finderOuterRingOk,
      finderCenterDark: shortQr.modules[3]?.[3],
      shortDarkModule: shortQr.modules[shortQr.size - 8]?.[8],
      longVersionAtLeast7: longQr.version >= 7,
      longSizeMatches: longQr.size === 17 + longQr.version * 4,
      longDarkModule: longQr.modules[longQr.size - 8]?.[8],
    }).toStrictEqual({
      shortVersionValid: true,
      shortSizeMatches: true,
      shortRowsMatch: true,
      finderOuterRingOk: true,
      finderCenterDark: true,
      shortDarkModule: true,
      longVersionAtLeast7: true,
      longSizeMatches: true,
      longDarkModule: true,
    });
  });
});
