/**
 * The integer reduction of the Context Breakdown.
 *
 * A provider reports one total. The parts are estimated, so their sum is
 * almost never that total. The reduction keeps one invariant that a reader
 * can trust: every level sums to its parent exactly. The largest-remainder
 * method keeps every part within one token of its proportional share.
 *
 * @module
 */

/**
 * Split a total across weighted parts as whole numbers.
 *
 * A part with no weight takes no token. The remaining seats go to the largest
 * fractional parts; a tie goes to the larger weight, then to the earlier part,
 * so the same input always gives the same output.
 * @param weights - the raw estimate of each part.
 * @param total - the integer total that the parts must sum to.
 * @returns one integer per weight, in the same order.
 */
export function allocateByLargestRemainder(
  weights: readonly number[],
  total: number
): number[] {
  if (weights.length === 0) {
    return [];
  }

  const sum = weights.reduce((totalWeight, weight) => totalWeight + weight, 0);
  if (total <= 0 || sum <= 0) {
    return weights.map(() => 0);
  }

  const exact = weights.map((weight) => (weight / sum) * total);
  const allocation = exact.map((value) => Math.floor(value));
  let remaining =
    total - allocation.reduce((assigned, value) => assigned + value, 0);

  const order = exact
    .map((value, index) => ({
      index,
      remainder: value - Math.floor(value),
      weight: weights[index] ?? 0,
    }))
    .filter((entry) => entry.weight > 0)
    .toSorted(
      (left, right) =>
        right.remainder - left.remainder ||
        right.weight - left.weight ||
        left.index - right.index
    );

  for (let seat = 0; remaining > 0 && order.length > 0; seat += 1) {
    const entry = order[seat % order.length];
    if (entry !== undefined) {
      allocation[entry.index] = (allocation[entry.index] ?? 0) + 1;
      remaining -= 1;
    }
  }

  return allocation;
}
