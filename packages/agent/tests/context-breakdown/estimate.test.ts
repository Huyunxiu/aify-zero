import { describe, expect, test } from "vitest";

import {
  estimateBreakdownValueTokens,
  estimateBreakdownTextTokens,
} from "../../src/context-breakdown/index.js";

describe("the CJK-aware text estimate", () => {
  test("prices ASCII and whitespace at a quarter of a token per character", () => {
    expect(estimateBreakdownTextTokens("a".repeat(400))).toBe(100);
    expect(estimateBreakdownTextTokens(" ".repeat(400))).toBe(100);
  });

  test("prices a Han character at one and a half tokens", () => {
    expect(estimateBreakdownTextTokens("汉".repeat(400))).toBe(600);
    expect(estimateBreakdownTextTokens("字")).toBe(2);
  });

  test("prices kana and fullwidth punctuation as CJK", () => {
    expect(estimateBreakdownTextTokens("かな")).toBe(3);
    expect(estimateBreakdownTextTokens("カナ")).toBe(3);
    expect(estimateBreakdownTextTokens("，。")).toBe(3);
  });

  test("prices another non-ASCII character at one token", () => {
    expect(estimateBreakdownTextTokens("é")).toBe(1);
    expect(estimateBreakdownTextTokens("😀")).toBe(1);
  });

  test("adds the weights of a mixed text and rounds up", () => {
    // 0.25 + 1.5 = 1.75
    expect(estimateBreakdownTextTokens("a汉")).toBe(2);
    // 0.75 + 1.5 = 2.25
    expect(estimateBreakdownTextTokens("a".repeat(3) + "汉")).toBe(3);
  });

  test("prices JSON by its serialized text", () => {
    expect(estimateBreakdownValueTokens({ name: "a".repeat(400) })).toBe(
      estimateBreakdownTextTokens(JSON.stringify({ name: "a".repeat(400) }))
    );
  });
});
