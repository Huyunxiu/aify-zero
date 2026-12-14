import { describe, expect, test } from "vitest";

import { composeSubagentNotice } from "../../src/subagent/notice";

describe("subagent structured artifact completion notice", () => {
  test("appends structured artifact list even when final report text is short", () => {
    const notice = composeSubagentNotice({
      parentSessionId: "parent-1",
      sessionId: "child-1",
      name: "AGENT-1",
      subagentType: "general",
      status: "done",
      report: "All done.",
      dropped: 0,
      artifacts: [
        {
          artifactId: "art-1",
          key: "landing-page",
          revisionNumber: 2,
          title: "Landing Page",
          kind: "html",
          fileCount: 3,
          totalBytes: 4096,
          sourcePath: "dist/index.html",
        },
      ],
    });

    expect(notice).toContain("All done.");
    expect(notice).toContain("Artifacts presented:");
    expect(notice).toContain("landing-page");
    expect(notice).toContain("v2");
    expect(notice).toContain("dist/index.html");
  });

  test("omits artifact section when subagent presented no artifacts", () => {
    const notice = composeSubagentNotice({
      parentSessionId: "parent-1",
      sessionId: "child-1",
      name: "AGENT-1",
      subagentType: "explore",
      status: "done",
      report: "Found the target function.",
      dropped: 0,
    });

    expect(notice).not.toContain("Artifacts presented:");
  });
});
