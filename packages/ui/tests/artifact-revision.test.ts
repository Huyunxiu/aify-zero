import type { ArtifactDetail, ArtifactRevision } from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import {
  artifactRevisionPinKey,
  resolveArtifactRevision,
} from "../src/blocks/preview/artifact-revision";

function makeRevision(
  artifactId: string,
  num: number,
  sessionId = "sess-1"
): ArtifactRevision {
  return {
    id: `${artifactId}-rev-${num}`,
    artifactId,
    sessionId,
    revisionNumber: num,
    turnId: `turn-${num}`,
    stepId: `step-${num}`,
    toolCallId: `tc-${num}`,
    description: `Revision ${num}`,
    entryPath: "index.html",
    sourcePath: "site",
    totalBytes: 120 * num,
    fileCount: 1,
    files: [
      {
        relativePath: "index.html",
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
    readonly currentRevision?: ArtifactRevision;
    readonly sessionId?: string;
  } = {}
): ArtifactDetail {
  const sessionId = options.sessionId ?? "sess-1";
  const revisions = revisionNumbers.map((num) =>
    makeRevision("art-1", num, sessionId)
  );
  const current = options.currentRevision ?? revisions.at(-1)!;
  return {
    id: "art-1",
    sessionId,
    botId: "bot-1",
    key: "art-1",
    title: "Artifact art-1",
    kind: "html",
    latestRevision: current.revisionNumber,
    archivedAt: null,
    createdAt: 1000,
    updatedAt: current.createdAt,
    currentRevision: current,
    revisions,
  };
}

function ids(result: ReturnType<typeof resolveArtifactRevision>) {
  return {
    active: result.activeRevision?.id,
    latest: result.latestRevision?.id,
    pinned: result.pinnedRevision?.id,
  };
}

describe(resolveArtifactRevision, () => {
  test("resolves nothing without a detail", () => {
    expect(
      ids(
        resolveArtifactRevision({ detail: undefined, pinnedRevisionNumber: 1 })
      )
    ).toStrictEqual({
      active: undefined,
      latest: undefined,
      pinned: undefined,
    });
  });

  test("follows the newest revision when no revision is pinned or selected", () => {
    expect(
      ids(resolveArtifactRevision({ detail: makeDetail([1, 2, 3]) }))
    ).toStrictEqual({
      active: "art-1-rev-3",
      latest: "art-1-rev-3",
      pinned: undefined,
    });
  });

  test("uses the current revision when the revision list is empty", () => {
    const current = makeRevision("art-1", 4);
    expect(
      ids(
        resolveArtifactRevision({
          detail: makeDetail([], { currentRevision: current }),
        })
      )
    ).toStrictEqual({
      active: "art-1-rev-4",
      latest: "art-1-rev-4",
      pinned: undefined,
    });
  });

  test("pins a revision by its number", () => {
    expect(
      ids(
        resolveArtifactRevision({
          detail: makeDetail([1, 2, 3]),
          pinnedRevisionNumber: 1,
        })
      )
    ).toStrictEqual({
      active: "art-1-rev-1",
      latest: "art-1-rev-3",
      pinned: "art-1-rev-1",
    });
  });

  test("pins a revision by its id", () => {
    expect(
      ids(
        resolveArtifactRevision({
          detail: makeDetail([1, 2, 3]),
          pinnedRevisionId: "art-1-rev-2",
        })
      )
    ).toStrictEqual({
      active: "art-1-rev-2",
      latest: "art-1-rev-3",
      pinned: "art-1-rev-2",
    });
  });

  test("prefers the pinned number over the pinned id", () => {
    expect(
      ids(
        resolveArtifactRevision({
          detail: makeDetail([1, 2, 3]),
          pinnedRevisionId: "art-1-rev-2",
          pinnedRevisionNumber: 1,
        })
      )
    ).toStrictEqual({
      active: "art-1-rev-1",
      latest: "art-1-rev-3",
      pinned: "art-1-rev-1",
    });
  });

  test("lets a selected revision override the pin", () => {
    expect(
      ids(
        resolveArtifactRevision({
          detail: makeDetail([1, 2, 3]),
          pinnedRevisionNumber: 1,
          selectedRevisionId: "art-1-rev-2",
        })
      )
    ).toStrictEqual({
      active: "art-1-rev-2",
      latest: "art-1-rev-3",
      pinned: "art-1-rev-1",
    });
  });

  test("ignores a selected revision that is no longer present", () => {
    expect(
      ids(
        resolveArtifactRevision({
          detail: makeDetail([1, 2, 3]),
          pinnedRevisionNumber: 1,
          selectedRevisionId: "art-1-rev-9",
        })
      )
    ).toStrictEqual({
      active: "art-1-rev-1",
      latest: "art-1-rev-3",
      pinned: "art-1-rev-1",
    });
  });

  test("falls back to the latest revision when the pin is missing", () => {
    expect(
      ids(
        resolveArtifactRevision({
          detail: makeDetail([2, 3]),
          pinnedRevisionNumber: 1,
        })
      )
    ).toStrictEqual({
      active: "art-1-rev-3",
      latest: "art-1-rev-3",
      pinned: undefined,
    });
  });

  test("resolves nothing when the detail belongs to another session", () => {
    expect(
      ids(
        resolveArtifactRevision({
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

describe(artifactRevisionPinKey, () => {
  test("names the number pin before the id pin", () => {
    expect(artifactRevisionPinKey({ pinnedRevisionNumber: 2 })).toBe(
      "number:2"
    );
    expect(
      artifactRevisionPinKey({
        pinnedRevisionId: "art-1-rev-2",
        pinnedRevisionNumber: 2,
      })
    ).toBe("number:2");
    expect(artifactRevisionPinKey({ pinnedRevisionId: "art-1-rev-2" })).toBe(
      "id:art-1-rev-2"
    );
    expect(artifactRevisionPinKey({})).toBeNull();
  });
});
