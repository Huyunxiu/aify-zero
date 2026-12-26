import { describe, expect, test } from "vitest";

import {
  findStaleGuideClaims,
  touchesCapabilitiesUi,
} from "./verify-guide-claims.js";

describe(touchesCapabilitiesUi, () => {
  test("recognizes a Capabilities UI path", () => {
    expect(
      touchesCapabilitiesUi([
        "packages/ui/src/blocks/capabilities/plugins/plugin-drawer.tsx",
      ])
    ).toBeTruthy();
    expect(
      touchesCapabilitiesUi([
        "packages/ui/src/routes/_shell/capabilities/plugins.tsx",
      ])
    ).toBeTruthy();
  });

  test("ignores unrelated changes", () => {
    expect(
      touchesCapabilitiesUi(["packages/server/src/plugin/plugin.service.ts"])
    ).toBeFalsy();
  });
});

const document = (source: string, added: number[]) => ({
  file: "docs/verify-aify-zero/features/plugin-local-link.md",
  addedLines: new Map([
    ["docs/verify-aify-zero/features/plugin-local-link.md", new Set(added)],
  ]),
  source,
});

describe(findStaleGuideClaims, () => {
  test("reports a stale claim added beside a Capabilities UI change", () => {
    const source = [
      "## How to get to it",
      "This slice has no settings page. The Operator uses the plugin RPC routes.",
    ].join("\n");
    const problems = findStaleGuideClaims({
      changedPaths: [
        "packages/ui/src/blocks/capabilities/plugins/plugin-drawer.tsx",
      ],
      documents: [document(source, [2])],
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ line: 2, claim: "no settings page" });
  });

  test("ignores the same claim when the change does not touch the UI", () => {
    const source = "This slice has no UI yet.";
    const problems = findStaleGuideClaims({
      changedPaths: ["packages/server/src/plugin/plugin.service.ts"],
      documents: [document(source, [1])],
    });
    expect(problems).toStrictEqual([]);
  });

  test("ignores lines the change did not add", () => {
    const source = [
      "no UI yet",
      "Now the Local link action is in Plugins.",
    ].join("\n");
    const problems = findStaleGuideClaims({
      changedPaths: [
        "packages/ui/src/blocks/capabilities/plugins/plugin-drawer.tsx",
      ],
      documents: [document(source, [2])],
    });
    expect(problems).toStrictEqual([]);
  });
});
