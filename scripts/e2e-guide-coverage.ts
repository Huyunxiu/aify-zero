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

export type PanelViewCoverageProblem =
  | { readonly kind: "unmapped-view"; readonly view: string }
  | {
      readonly kind: "missing-surface";
      readonly view: string;
      readonly file: string;
    }
  | {
      readonly kind: "missing-feature";
      readonly view: string;
      readonly file: string;
    };

const E2E_CASE = /^e2e\/[^/]+\.e2e\.ts$/u;
const CASES_HEADING = /^## Cases by surface\s*$/mu;

/** Session Panel views that a browser E2E case must open and assert. */
export const VIEW_E2E_CASES: Readonly<Record<string, readonly string[]>> = {
  activity: ["e2e/delegation-run.e2e.ts"],
  files: ["e2e/external-open.e2e.ts"],
  outputs: ["e2e/artifacts-and-deliverables.e2e.ts"],
  review: ["e2e/journey.e2e.ts"],
  side: ["e2e/side-session.e2e.ts"],
  trace: ["e2e/trace-view.e2e.ts"],
};

/**
 * Pickable views without a committed browser E2E case.
 *
 * An entry is an explicit, reviewable gap. Remove it when a case covers the
 * view. Add one only with the reason in the value.
 */
export const VIEW_E2E_EXCEPTIONS: Readonly<Record<string, string>> = {
  terminal:
    "No committed browser e2e case yet; live acceptance covers the view today.",
};

/** Read the ordered pickable view names from `views.tsx`. */
export const parsePickableViews = (source: string): readonly string[] => {
  const block = /export const PICKABLE_VIEWS = \[([\s\S]*?)\] as const/u.exec(
    source
  );
  if (block?.[1] === undefined) {
    return [];
  }
  return [...block[1].matchAll(/"([^"]+)"/gu)].map((entry) => entry[1] ?? "");
};

/** Pickable views that have no mapped browser case and no explicit exception. */
export const findUncoveredPanelViews = (input: {
  readonly pickableViews: readonly string[];
  readonly e2eGuide: string;
  readonly featureMap: string;
  readonly viewCases?: Readonly<Record<string, readonly string[]>>;
  readonly exceptions?: Readonly<Record<string, string>>;
}): PanelViewCoverageProblem[] => {
  const bySurface = casesBySurface(input.e2eGuide);
  const viewCases = input.viewCases ?? VIEW_E2E_CASES;
  const exceptions = input.exceptions ?? VIEW_E2E_EXCEPTIONS;
  const problems: PanelViewCoverageProblem[] = [];

  for (const view of input.pickableViews) {
    if ((exceptions[view] ?? "").trim().length > 0) {
      continue;
    }
    const files = viewCases[view] ?? [];
    if (files.length === 0) {
      problems.push({ kind: "unmapped-view", view });
      continue;
    }
    for (const file of files) {
      const name = path.basename(file);
      if (!bySurface.includes(name)) {
        problems.push({ kind: "missing-surface", view, file });
      }
      if (!input.featureMap.includes(name)) {
        problems.push({ kind: "missing-feature", view, file });
      }
    }
  }

  return problems;
};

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

/** Changed E2E cases that are absent from either acceptance entry point. */
export const findUnmappedE2eCases = (input: {
  readonly changedPaths: readonly string[];
  readonly e2eGuide: string;
  readonly featureMap: string;
}): E2eGuideCoverageProblem[] => {
  const bySurface = casesBySurface(input.e2eGuide);

  return input.changedPaths
    .filter((file) => {
      if (!E2E_CASE.test(file)) {
        return false;
      }
      const name = path.basename(file);
      return !bySurface.includes(name) || !input.featureMap.includes(name);
    })
    .toSorted()
    .map((file) => ({ file }));
};
