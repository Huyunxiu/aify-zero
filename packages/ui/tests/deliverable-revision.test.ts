import type {
  DeliverableDetail,
  DeliverableRevision,
} from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import {
  deliverableRevisionPinKey,
  resolveDeliverableRevision,
} from "../src/blocks/preview/deliverable-revision";

function makeRevision(
  deliverableId: string,
  num: number,
  sessionId = "sess-1"
): DeliverableRevision {
  return {
    id: `${deliverableId}-rev-${num}`,
    deliverableId,
    sessionId,
    revisionNumber: num,
    turnId: `turn-${num}`,
    stepId: `step-${num}`,
    toolCallId: `tc-${num}`,
    description: `Revision ${num}`,
    entryPath: "report.html",
    sourcePath: "report",
    totalBytes: 120 * num,
    fileCount: 1,
    files: [
      {
        relativePath: "report.html",
        sha256: String(num).repeat(64).slice(0, 64),
        bytes: 120 * num,
        mediaType: "text/html; charset=utf-8",
      },
    ],
    createdAt: 1000 * num,
  };
}

function makeDetail(
  revisionNumbers: readonly number[],
  options: {
    readonly currentRevision?: DeliverableRevision;
    readonly sessionId?: string;
  } = {}
): DeliverableDetail {
  const sessionId = options.sessionId ?? "sess-1";
  const revisions = revisionNumbers.map((num) =>
    makeRevision("dlv-1", num, sessionId)
  );
  const current = options.currentRevision ?? revisions.at(-1)!;
  return {
    id: "dlv-1",
    sessionId,
    botId: "bot-1",
    key: "dlv-1",
    title: "Deliverable dlv-1",
    kind: "document",
    latestRevision: current.revisionNumber,
    archivedAt: null,
    createdAt: 1000,
    updatedAt: current.createdAt,
    currentRevision: current,
    revisions,
  };
}

function ids(result: ReturnType<typeof resolveDeliverableRevision>) {
  return {
    active: result.activeRevision?.id,
    latest: result.latestRevision?.id,
    pinned: result.pinnedRevision?.id,
  };
}

describe(resolveDeliverableRevision, () => {
  test("resolves nothing without a detail", () => {
    expect(
      ids(
        resolveDeliverableRevision({
          detail: undefined,
          pinnedRevisionNumber: 1,
        })
      )
    ).toStrictEqual({
      active: undefined,
      latest: undefined,
      pinned: undefined,
    });
  });

  test("follows the newest revision when no revision is pinned or selected", () => {
    expect(
      ids(resolveDeliverableRevision({ detail: makeDetail([1, 2, 3]) }))
    ).toStrictEqual({
      active: "dlv-1-rev-3",
      latest: "dlv-1-rev-3",
      pinned: undefined,
    });
  });

  test("uses the current revision when the revision list is empty", () => {
    const current = makeRevision("dlv-1", 4);
    expect(
      ids(
        resolveDeliverableRevision({
          detail: makeDetail([], { currentRevision: current }),
        })
      )
    ).toStrictEqual({
      active: "dlv-1-rev-4",
      latest: "dlv-1-rev-4",
      pinned: undefined,
    });
  });

  test("pins a revision by number or id and lets selection override the pin", () => {
    expect(
      ids(
        resolveDeliverableRevision({
          detail: makeDetail([1, 2, 3]),
          pinnedRevisionNumber: 1,
          pinnedRevisionId: "dlv-1-rev-2",
        })
      )
    ).toStrictEqual({
      active: "dlv-1-rev-1",
      latest: "dlv-1-rev-3",
      pinned: "dlv-1-rev-1",
    });

    expect(
      ids(
        resolveDeliverableRevision({
          detail: makeDetail([1, 2, 3]),
          pinnedRevisionNumber: 1,
          selectedRevisionId: "dlv-1-rev-2",
        })
      )
    ).toStrictEqual({
      active: "dlv-1-rev-2",
      latest: "dlv-1-rev-3",
      pinned: "dlv-1-rev-1",
    });
  });

  test("falls back to latest when pin is missing and returns empty for wrong session", () => {
    expect(
      ids(
        resolveDeliverableRevision({
          detail: makeDetail([2, 3]),
          pinnedRevisionNumber: 1,
        })
      )
    ).toStrictEqual({
      active: "dlv-1-rev-3",
      latest: "dlv-1-rev-3",
      pinned: undefined,
    });

    expect(
      ids(
        resolveDeliverableRevision({
          detail: makeDetail([1, 2], { sessionId: "sess-2" }),
          expectedSessionId: "sess-1",
          pinnedRevisionNumber: 1,
        })
      )
    ).toStrictEqual({
      active: undefined,
      latest: undefined,
      pinned: undefined,
    });
  });
});

describe(deliverableRevisionPinKey, () => {
  test("names the number pin before the id pin", () => {
    expect(deliverableRevisionPinKey({ pinnedRevisionNumber: 2 })).toBe(
      "number:2"
    );
    expect(
      deliverableRevisionPinKey({
        pinnedRevisionId: "dlv-1-rev-2",
        pinnedRevisionNumber: 2,
      })
    ).toBe("number:2");
    expect(deliverableRevisionPinKey({ pinnedRevisionId: "dlv-1-rev-2" })).toBe(
      "id:dlv-1-rev-2"
    );
    expect(deliverableRevisionPinKey({})).toBeNull();
  });
});
