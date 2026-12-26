import { describe, expect, test } from "vitest";

import { composeSubagentNotice } from "../../src/subagent/notice";

describe("subagent structured deliverable completion notice", () => {
  test("appends structured deliverable list even when final report text is short", () => {
    const notice = composeSubagentNotice({
      parentSessionId: "parent-1",
      sessionId: "child-1",
      name: "AGENT-1",
      subagentType: "general",
      status: "done",
      report: "All done.",
      dropped: 0,
      deliverables: [
        {
          deliverableId: "del-1",
          key: "landing-page",
          revisionNumber: 2,
          title: "Landing Page",
          kind: "document",
          fileCount: 3,
          totalBytes: 4096,
          sourcePath: "dist/index.html",
        },
      ],
    });

    expect(notice).toContain("All done.");
    expect(notice).toContain("Deliverables presented:");
    expect(notice).toContain("landing-page");
    expect(notice).toContain("v2");
    expect(notice).toContain("dist/index.html");
  });

  test("omits deliverable section when subagent presented no deliverables", () => {
    const notice = composeSubagentNotice({
      parentSessionId: "parent-1",
      sessionId: "child-1",
      name: "AGENT-1",
      subagentType: "explore",
      status: "done",
      report: "Found the target function.",
      dropped: 0,
    });

    expect(notice).not.toContain("Deliverables presented:");
  });
});
