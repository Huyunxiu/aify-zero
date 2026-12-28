/**
 * Check that changed E2E cases have a surface entry in the verification guide.
 *
 * A case named only in a prose section is still hard to find during acceptance.
 * The Cases-by-surface table in `docs/testing/e2e.md` and the feature map are the
 * two starting points an Operator reads.
 */
import path from "node:path";

export type E2eGuideCoverageProblem = {
  readonly file: string;
};

const E2E_CASE = /^e2e\/[^/]+\.e2e\.ts$/u;
const CASES_HEADING = /^## Cases by surface\s*$/mu;

/** The table body below "Cases by surface", without later prose sections. */
export const casesBySurface = (source: string): string => {
  const heading = CASES_HEADING.exec(source);
  if (heading === null) {
    return "";
  }

  const rest = source.slice(heading.index + heading[0].length);
  const nextHeading = /^## /mu.exec(rest);

  return nextHeading === null ? rest : rest.slice(0, nextHeading.index);
};

/** Changed E2E cases that are absent from both acceptance entry points. */
export const findUnmappedE2eCases = (input: {
  readonly changedPaths: readonly string[];
  readonly e2eGuide: string;
  readonly featureMap: string;
}): E2eGuideCoverageProblem[] => {
  const mapped = `${casesBySurface(input.e2eGuide)}\n${input.featureMap}`;

  return input.changedPaths
    .filter(
      (file) => E2E_CASE.test(file) && !mapped.includes(path.basename(file))
    )
    .toSorted()
    .map((file) => ({ file }));
};
