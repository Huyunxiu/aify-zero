/**
 * The rule behind `check-verify-guide`, as code.
 *
 * The local verification guide (`docs/verify-aify-zero`) tells a future acceptance
 * pass how a feature is reached. When a change ships a browser surface for a feature
 * the guide still calls "no UI" or "no settings page", the guide has drifted: the
 * next pass reads the stale sentence and skips the browser proof. This rule reports
 * a stale capability claim on a line this change added or changed, only when the
 * change also touches the matching browser surface.
 */
export type GuideClaimProblem = {
  readonly file: string;
  readonly line: number;
  readonly claim: string;
};

/** A claim that a plugin feature has no browser UI yet. */
const STALE_PLUGIN_CLAIM =
  /\b(?:no UI(?: yet)?|no settings page|no browser|with no browser)\b|暂无 ?UI|没有设置页|没有界面|无浏览器/u;

/** Whether the change touches the Capabilities browser surface. */
export const touchesCapabilitiesUi = (
  changedPaths: readonly string[]
): boolean =>
  changedPaths.some(
    (file) =>
      file.startsWith("packages/ui/src/blocks/capabilities/") ||
      file.startsWith("packages/ui/src/routes/_shell/capabilities/")
  );

/** Markdown lines a plugin guide adds or changes that still claim an absent UI. */
export function findStaleGuideClaims(input: {
  readonly changedPaths: readonly string[];
  readonly documents: readonly {
    readonly file: string;
    readonly addedLines: ReadonlyMap<string, ReadonlySet<number>>;
    readonly source: string;
  }[];
}): GuideClaimProblem[] {
  if (!touchesCapabilitiesUi(input.changedPaths)) {
    return [];
  }
  const problems: GuideClaimProblem[] = [];
  for (const document of input.documents) {
    if (!document.file.startsWith("docs/verify-aify-zero/")) {
      continue;
    }
    const lines = document.addedLines.get(document.file);
    if (lines === undefined) {
      continue;
    }
    const sourceLines = document.source.split("\n");
    for (const lineNumber of [...lines].toSorted((a, b) => a - b)) {
      const line = sourceLines[lineNumber - 1] ?? "";
      const match = STALE_PLUGIN_CLAIM.exec(line);
      if (match !== null) {
        problems.push({
          file: document.file,
          line: lineNumber,
          claim: match[0],
        });
      }
    }
  }
  return problems;
}
