import { describe, expect, test } from "vitest";

import {
  formatContext,
  fromKilotokens,
  toKilotokens,
} from "../src/blocks/settings/context-window";

describe("context window", () => {
  test("a million tokens is one thousand kilotokens", () => {
    expect(toKilotokens(1_000_000)).toBe(1000);
  });

  test("a million tokens reads as 1M", () => {
    expect(formatContext(1_000_000)).toBe("1M");
  });

  test("the displayed k value round-trips to the saved token count", () => {
    expect(fromKilotokens(toKilotokens(1_000_000))).toBe(1_000_000);
  });

  test("a provider-reported window keeps its real token count", () => {
    expect(formatContext(922_000)).toBe("922k");
    expect(toKilotokens(922_000)).toBe(922);
  });

  test("a window of 2^20 tokens still reads as one million", () => {
    expect(formatContext(1_048_576)).toBe("1M");
    expect(toKilotokens(1_048_576)).toBe(1048.58);
  });
});
