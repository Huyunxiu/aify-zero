import { describe, expect, test } from "vitest";

import { allocateByLargestRemainder } from "../../src/context-breakdown/index.js";

const total = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0);

describe("the largest-remainder allocation", () => {
  test("sums to the requested total", () => {
    for (const weights of [
      [1, 1, 1],
      [1, 2, 3],
      [10, 1],
      [0.4, 0.3, 0.2, 0.1],
      [1000, 1],
    ]) {
      expect(total(allocateByLargestRemainder(weights, 100))).toBe(100);
    }
  });

  test("gives the remainder to the largest fractions, then the larger weight", () => {
    expect(allocateByLargestRemainder([1, 2, 3], 100)).toStrictEqual([
      17, 33, 50,
    ]);
    expect(allocateByLargestRemainder([1, 1, 1], 10)).toStrictEqual([4, 3, 3]);
    expect(allocateByLargestRemainder([1, 1, 1], 2)).toStrictEqual([1, 1, 0]);
  });

  test("keeps a zero weight at zero", () => {
    expect(allocateByLargestRemainder([0, 1], 5)).toStrictEqual([0, 5]);
    expect(allocateByLargestRemainder([0, 0, 0], 5)).toStrictEqual([0, 0, 0]);
  });

  test("handles an empty list and a non-positive total", () => {
    expect(allocateByLargestRemainder([], 5)).toStrictEqual([]);
    expect(allocateByLargestRemainder([1, 1], 0)).toStrictEqual([0, 0]);
    expect(allocateByLargestRemainder([1, 1], -1)).toStrictEqual([0, 0]);
  });

  test("never hands a fraction to a zero weight, even at the boundary", () => {
    // The exact shares are 0.5, 0.5, and 0; the two positive weights alternate.
    expect(allocateByLargestRemainder([1, 1, 0], 1)).toStrictEqual([1, 0, 0]);
  });
});
