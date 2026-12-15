// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type * as RouterModule from "@tanstack/react-router";
import type {
  ArtifactDetail,
  ArtifactRevision,
  ArtifactSummary,
  BotArtifactItem,
} from "@workspace/agent-client";
import type * as OrpcModule from "@workspace/ui/lib/orpc";
import type * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ArtifactPage } from "../src/blocks/artifact-page";
import { ArtifactStrip } from "../src/blocks/artifact-strip";
import { BotArtifactsSection } from "../src/blocks/bots/bot-artifacts-section";
import type * as BotSettingsModule from "../src/blocks/bots/bot-settings-context";
import { artifactPageUrl } from "../src/blocks/preview/artifact-url";
import { ArtifactsView } from "../src/blocks/session-panel/artifacts-view";
import { invalidateArtifacts } from "../src/lib/artifacts-changed";
import "../src/i18n";

type ArtifactDetailWithLocal = ArtifactDetail & {
  localEntryPaths: Record<string, string>;
};

const {
  canGoBackMock,
  getArtifactMock,
  historyBackMock,
  listArtifactsMock,
  listByBotMock,
  navigateMock,
  prepareLocalOpenMock,
  restoreArtifactMock,
} = vi.hoisted(() => ({
  canGoBackMock: vi.fn<() => boolean>(() => false),
  getArtifactMock: vi.fn<() => Promise<ArtifactDetailWithLocal>>(),
  historyBackMock: vi.fn<() => void>(),
  listArtifactsMock: vi.fn<() => Promise<{ artifacts: ArtifactSummary[] }>>(),
  listByBotMock: vi.fn<() => Promise<{ artifacts: BotArtifactItem[] }>>(),
  navigateMock: vi.fn<() => void>(),
  prepareLocalOpenMock: vi.fn<() => Promise<{ path: string }>>(),
  restoreArtifactMock: vi.fn<() => Promise<Record<string, never>>>(),
}));

vi.mock(
  import("@tanstack/react-router"),
  () =>
    ({
      Link: ({
        children,
        params,
        to,
        ...rest
      }: {
        readonly children: React.ReactNode;
        readonly params?: Record<string, string>;
        readonly to: string;
        readonly className?: string;
      }) => {
        const href = params?.sessionId
          ? to.replace("$sessionId", encodeURIComponent(params.sessionId))
          : to;
        return (
          <a href={href} {...rest}>
            {children}
          </a>
        );
      },
      useNavigate: () => navigateMock,
      useRouter: () => ({
        navigate: navigateMock,
        history: {
          canGoBack: () => canGoBackMock(),
          back: historyBackMock,
        },
      }),
    }) as unknown as typeof RouterModule
);

vi.mock(
  import("@workspace/ui/lib/orpc"),
  () =>
    ({
      client: {
        artifact: {
          archive: vi.fn<() => Promise<void>>(),
          adoptIntoSession: vi.fn<() => Promise<void>>(),
          delete: vi.fn<() => Promise<void>>(),
          deleteRevision: vi.fn<() => Promise<void>>(),
          get: getArtifactMock,
          list: listArtifactsMock,
          listByBot: listByBotMock,
          prepareLocalOpen: prepareLocalOpenMock,
          restore: restoreArtifactMock,
        },
      },
    }) as unknown as typeof OrpcModule
);

vi.mock(
  import("../src/blocks/bots/bot-settings-context"),
  () =>
    ({
      useBotSettings: () => ({
        bot: { id: "bot-1" },
      }),
    }) as unknown as typeof BotSettingsModule
);

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function makeRevision(num: number): ArtifactRevision {
  return {
    id: `rev-${num}`,
    artifactId: "art-1",
    sessionId: "sess-1",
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
  revisionNumbers: readonly number[]
): ArtifactDetailWithLocal {
  const revisions = revisionNumbers.map(makeRevision);
  const current = revisions.at(-1)!;
  const localEntryPaths: Record<string, string> = {};
  for (const rev of revisions) {
    localEntryPaths[rev.id] = `/tmp/obj-${rev.revisionNumber}`;
  }
  return {
    id: "art-1",
    sessionId: "sess-1",
    botId: "bot-1",
    key: "landing",
    title: "Landing Page",
    kind: "html",
    latestRevision: current.revisionNumber,
    archivedAt: null,
    createdAt: 1000,
    updatedAt: current.createdAt,
    currentRevision: current,
    revisions,
    localEntryPaths,
  };
}

function makeSummary(detail: ArtifactDetail): ArtifactSummary {
  return {
    id: detail.id,
    sessionId: detail.sessionId,
    botId: detail.botId,
    key: detail.key,
    title: detail.title,
    kind: detail.kind,
    latestRevision: detail.latestRevision,
    archivedAt: detail.archivedAt,
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
    currentRevision: detail.currentRevision,
  };
}

async function waitForUi(assertion: () => void) {
  let lastError: unknown;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    });
    try {
      assertion();
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(
    lastError instanceof Error
      ? lastError.message
      : `UI condition did not pass: ${String(lastError)}`,
    { cause: lastError }
  );
}

function mountWithQuery(
  node: React.ReactNode,
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>
    );
  });
  return {
    container,
    queryClient,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe("ArtifactPage and entry points", () => {
  const openSpy = vi.fn<typeof window.open>();
  const originalOpen = window.open;

  beforeEach(() => {
    vi.clearAllMocks();
    canGoBackMock.mockReturnValue(false);
    delete window.aifyDesktop;
    window.open = openSpy;
  });

  afterEach(() => {
    delete window.aifyDesktop;
    window.open = originalOpen;
    document.body.innerHTML = "";
  });

  test("builds standalone URL with optional revision and mode", () => {
    expect(
      artifactPageUrl({
        sessionId: "s/1",
        artifactId: "a-1",
        revisionNumber: 2,
        mode: "source",
      })
    ).toBe(
      `${window.location.origin}/artifacts/s%2F1/a-1?revision=2&mode=source`
    );
  });

  test("auto-follows new revisions when unpinned and supports unpinning back to latest", async () => {
    getArtifactMock
      .mockResolvedValueOnce(makeDetail([1]))
      .mockResolvedValueOnce(makeDetail([1, 2]))
      .mockResolvedValueOnce(makeDetail([1, 2, 3]))
      .mockResolvedValue(makeDetail([1, 2, 3, 4]));

    const mounted = mountWithQuery(
      <ArtifactPage artifactId="art-1" sessionId="sess-1" />
    );
    await waitForUi(() => {
      expect(
        mounted.container.querySelector('[data-part="artifact-page"]')
      ).not.toBeNull();
      expect(
        mounted.container.querySelector("iframe")?.getAttribute("src")
      ).toContain("/api/artifact/sess-1/rev-1/index.html");
      expect(
        mounted.container.querySelector('a[href="/sessions/sess-1"]')
      ).not.toBeNull();
    });

    // Push v2 and invalidate via artifacts.changed helper: unpinned view advances to rev-2.
    act(() => {
      invalidateArtifacts(mounted.queryClient, {
        sessionId: "sess-1",
        artifactId: "art-1",
      });
    });
    await waitForUi(() => {
      expect(
        mounted.container.querySelector("iframe")?.getAttribute("src")
      ).toContain("/api/artifact/sess-1/rev-2/index.html");
    });

    // Click v1 pill to pin an older revision, then push v3: iframe stays on rev-1.
    const v1Button = [...mounted.container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "v1"
    );
    act(() => {
      v1Button!.click();
    });
    expect({
      v1Found: v1Button !== undefined,
      src: mounted.container.querySelector("iframe")?.getAttribute("src"),
    }).toStrictEqual({
      v1Found: true,
      src: expect.stringContaining("/api/artifact/sess-1/rev-1/index.html"),
    });

    act(() => {
      invalidateArtifacts(mounted.queryClient, {
        sessionId: "sess-1",
        artifactId: "art-1",
      });
    });
    await waitForUi(() => {
      const labels = [...mounted.container.querySelectorAll("button")].map(
        (btn) => btn.textContent
      );
      expect(labels).toContain("v3");
      expect(
        mounted.container.querySelector("iframe")?.getAttribute("src")
      ).toContain("/api/artifact/sess-1/rev-1/index.html");
    });

    // Clicking the latest pill (v3) unpins and follows v4 when it arrives.
    const v3Button = [...mounted.container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "v3"
    );
    act(() => {
      v3Button!.click();
    });
    act(() => {
      invalidateArtifacts(mounted.queryClient, {
        sessionId: "sess-1",
        artifactId: "art-1",
      });
    });
    await waitForUi(() => {
      const labels = [...mounted.container.querySelectorAll("button")].map(
        (btn) => btn.textContent
      );
      expect(labels).toContain("v4");
      expect(
        mounted.container.querySelector("iframe")?.getAttribute("src")
      ).toContain("/api/artifact/sess-1/rev-4/index.html");
    });

    mounted.unmount();
  });

  test("locks to requested ?revision= and shows missing state on error", async () => {
    getArtifactMock
      .mockResolvedValueOnce(makeDetail([1, 2]))
      .mockResolvedValueOnce(makeDetail([1, 2, 3]));

    const pinned = mountWithQuery(
      <ArtifactPage
        artifactId="art-1"
        requestedRevision={1}
        sessionId="sess-1"
      />
    );
    await waitForUi(() => {
      expect(
        pinned.container.querySelector("iframe")?.getAttribute("src")
      ).toContain("/api/artifact/sess-1/rev-1/index.html");
    });

    act(() => {
      invalidateArtifacts(pinned.queryClient, {
        sessionId: "sess-1",
        artifactId: "art-1",
      });
    });
    await waitForUi(() => {
      const labels = [...pinned.container.querySelectorAll("button")].map(
        (btn) => btn.textContent
      );
      expect(labels).toContain("v3");
      expect(
        pinned.container.querySelector("iframe")?.getAttribute("src")
      ).toContain("/api/artifact/sess-1/rev-1/index.html");
    });
    pinned.unmount();

    getArtifactMock.mockRejectedValueOnce(new Error("not found"));
    const missing = mountWithQuery(
      <ArtifactPage artifactId="art-missing" sessionId="sess-1" />
    );
    await waitForUi(() => {
      expect(
        missing.container.querySelector('[data-part="artifact-missing"]')
      ).not.toBeNull();
    });
    missing.unmount();
  });

  test("rejects a path sessionId that does not own the Artifact", async () => {
    getArtifactMock.mockResolvedValue(makeDetail([1]));
    const mounted = mountWithQuery(
      <ArtifactPage artifactId="art-1" sessionId="other-session" />
    );
    await waitForUi(() => {
      expect(
        mounted.container.querySelector('[data-part="artifact-missing"]')
      ).not.toBeNull();
    });
    expect(mounted.container.querySelector("iframe")).toBeNull();
    mounted.unmount();
  });

  test("reports revision pin and mode changes for URL synchronization", async () => {
    getArtifactMock.mockResolvedValue(makeDetail([1, 2]));
    const onPinnedRevisionChange =
      vi.fn<(revisionNumber: number | null) => void>();
    const onModeChange = vi.fn<(mode: "preview" | "source") => void>();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("<html></html>", { status: 200 }));
    const mounted = mountWithQuery(
      <ArtifactPage
        artifactId="art-1"
        onModeChange={onModeChange}
        onPinnedRevisionChange={onPinnedRevisionChange}
        sessionId="sess-1"
      />
    );
    try {
      await waitForUi(() => {
        expect(
          mounted.container.querySelector("iframe")?.getAttribute("src")
        ).toContain("/api/artifact/sess-1/rev-2/index.html");
      });
      const buttonWithText = (text: string) =>
        [...mounted.container.querySelectorAll("button")].find(
          (btn) => btn.textContent === text
        );

      act(() => {
        buttonWithText("v1")!.click();
      });
      expect(onPinnedRevisionChange).toHaveBeenLastCalledWith(1);

      act(() => {
        buttonWithText("v2")!.click();
      });
      expect(onPinnedRevisionChange).toHaveBeenLastCalledWith(null);

      act(() => {
        buttonWithText("Source")!.click();
      });
      expect(onModeChange).toHaveBeenLastCalledWith("source");
    } finally {
      fetchSpy.mockRestore();
      mounted.unmount();
    }
  });

  test("invalidates Bot Artifacts portfolio queries on artifact changes", () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    invalidateArtifacts(queryClient, {
      sessionId: "sess-1",
      artifactId: "art-1",
    });
    expect(
      invalidate.mock.calls.map(([filters]) => filters?.queryKey)
    ).toStrictEqual([
      ["artifacts", "sess-1"],
      ["artifact-detail", "art-1"],
      ["bot-artifacts"],
    ]);
  });

  test("opens standalone Artifact Page from ArtifactStrip", () => {
    const onOpenPanel = vi.fn<() => void>();
    const stripMount = mountWithQuery(
      <ArtifactStrip
        artifacts={[
          {
            artifactId: "art-1",
            key: "landing",
            revisionNumber: 2,
            title: "Landing Page",
            kind: "html",
          },
        ]}
        onOpenArtifact={onOpenPanel}
        sessionId="sess-1"
      />
    );
    const stripNewTabBtn =
      stripMount.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Open in new tab"]'
      );
    expect(stripNewTabBtn).not.toBeNull();
    expect(stripNewTabBtn!.closest("button")).toBe(stripNewTabBtn);
    act(() => {
      stripNewTabBtn!.click();
    });
    expect(openSpy).toHaveBeenLastCalledWith(
      `${window.location.origin}/artifacts/sess-1/art-1?revision=2`,
      "_blank",
      "noopener,noreferrer"
    );
    expect(onOpenPanel).not.toHaveBeenCalled();
    stripMount.unmount();
  });

  test("opens standalone Artifact Page from ArtifactsView", async () => {
    const detail = makeDetail([1, 2]);
    const summary = makeSummary(detail);
    listArtifactsMock.mockResolvedValue({ artifacts: [summary] });
    getArtifactMock.mockResolvedValue(detail);

    const viewMount = mountWithQuery(
      <ArtifactsView active sessionId="sess-1" />
    );
    await waitForUi(() => {
      expect(
        viewMount.container.querySelector(
          'button[aria-label="Open in new tab"]'
        )
      ).not.toBeNull();
    });
    const viewNewTabBtn = viewMount.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Open in new tab"]'
    );
    act(() => {
      viewNewTabBtn!.click();
    });
    expect(openSpy).toHaveBeenLastCalledWith(
      `${window.location.origin}/artifacts/sess-1/art-1`,
      "_blank",
      "noopener,noreferrer"
    );
    viewMount.unmount();
  });

  test("opens standalone Artifact Page from BotArtifactsSection", async () => {
    const detail = makeDetail([1, 2]);
    const summary = makeSummary(detail);
    const botItem: BotArtifactItem = {
      ...summary,
      sessionTitle: "Main Session",
      sessionKind: "main",
    };
    listByBotMock.mockResolvedValue({ artifacts: [botItem] });
    getArtifactMock.mockResolvedValue(detail);

    const botMount = mountWithQuery(<BotArtifactsSection />);
    await waitForUi(() => {
      expect(
        botMount.container.querySelector('button[aria-label="Open in new tab"]')
      ).not.toBeNull();
    });
    const botNewTabBtn = botMount.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Open in new tab"]'
    );
    act(() => {
      botNewTabBtn!.click();
    });
    expect(openSpy).toHaveBeenLastCalledWith(
      `${window.location.origin}/artifacts/sess-1/art-1?revision=2`,
      "_blank",
      "noopener,noreferrer"
    );
    botMount.unmount();
  });

  test("omits Open with system app action on Web", async () => {
    getArtifactMock.mockResolvedValue(makeDetail([1, 2]));
    const mounted = mountWithQuery(
      <ArtifactPage artifactId="art-1" sessionId="sess-1" />
    );
    await waitForUi(() => {
      expect(
        mounted.container.querySelector("iframe")?.getAttribute("src")
      ).toContain("/api/artifact/sess-1/rev-2/index.html");
    });

    expect(
      mounted.container.querySelector(
        'button[aria-label="Open with system app"]'
      )
    ).toBeNull();
    mounted.unmount();
  });

  test("navigates in-window in Desktop and uses history back on ArtifactPage", async () => {
    window.aifyDesktop = {
      platform: "darwin",
      useServer: vi.fn<() => Promise<string>>().mockResolvedValue(""),
      getServerStatus: () => ({
        state: "ready",
        origin: "http://127.0.0.1:43123",
      }),
      onServerStatus: () => 1,
      offServerStatus: vi.fn<() => void>(),
    };
    canGoBackMock.mockReturnValue(true);
    getArtifactMock.mockResolvedValue(makeDetail([1, 2]));

    const stripMount = mountWithQuery(
      <ArtifactStrip
        artifacts={[
          {
            artifactId: "art-1",
            key: "landing",
            revisionNumber: 2,
            title: "Landing Page",
            kind: "html",
          },
        ]}
        sessionId="sess-1"
      />
    );
    const fullScreenBtn = stripMount.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Full screen"]'
    );
    expect(fullScreenBtn).not.toBeNull();
    act(() => {
      fullScreenBtn!.click();
    });
    expect(navigateMock).toHaveBeenLastCalledWith({
      to: "/artifacts/$sessionId/$artifactId",
      params: { sessionId: "sess-1", artifactId: "art-1" },
      search: { revision: 2 },
    });
    expect(openSpy).not.toHaveBeenCalled();
    stripMount.unmount();

    const pageMount = mountWithQuery(
      <ArtifactPage artifactId="art-1" sessionId="sess-1" />
    );
    await waitForUi(() => {
      expect(
        [...pageMount.container.querySelectorAll("button")].find(
          (btn) => btn.textContent === "Back"
        )
      ).toBeDefined();
    });
    const backBtn = [...pageMount.container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Back"
    );
    act(() => {
      backBtn!.click();
    });
    expect(historyBackMock).toHaveBeenCalledOnce();
    pageMount.unmount();
  });

  test("opens HTML artifact via local HTTP preview URL in Desktop system browser", async () => {
    const openExternalMock = vi
      .fn<(url: string) => Promise<void>>()
      .mockResolvedValue();
    const openPathMock = vi
      .fn<(targetPath: string) => Promise<string>>()
      .mockResolvedValue("");
    window.aifyDesktop = {
      platform: "darwin",
      useServer: vi.fn<() => Promise<string>>().mockResolvedValue(""),
      getServerStatus: () => ({
        state: "ready",
        origin: "http://127.0.0.1:43123",
      }),
      onServerStatus: () => 1,
      offServerStatus: vi.fn<() => void>(),
      openExternal: openExternalMock,
      openPath: openPathMock,
    };
    getArtifactMock.mockResolvedValue(makeDetail([1, 2]));

    const mounted = mountWithQuery(
      <ArtifactPage artifactId="art-1" sessionId="sess-1" />
    );
    await waitForUi(() => {
      expect(
        mounted.container.querySelector(
          'button[aria-label="Open with system app"]'
        )
      ).not.toBeNull();
    });

    const openBtn = mounted.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Open with system app"]'
    );
    act(() => {
      openBtn!.click();
    });

    await waitForUi(() => {
      expect(openExternalMock).toHaveBeenCalledWith(
        "http://127.0.0.1:43123/api/artifact/sess-1/rev-2/index.html"
      );
    });
    expect(prepareLocalOpenMock).not.toHaveBeenCalled();
    expect(openPathMock).not.toHaveBeenCalled();
    mounted.unmount();
  });

  test("opens non-HTML artifact in Desktop via prepareLocalOpen named path", async () => {
    const openExternalMock = vi
      .fn<(url: string) => Promise<void>>()
      .mockResolvedValue();
    const openPathMock = vi
      .fn<(targetPath: string) => Promise<string>>()
      .mockResolvedValue("");
    window.aifyDesktop = {
      platform: "darwin",
      useServer: vi.fn<() => Promise<string>>().mockResolvedValue(""),
      getServerStatus: () => ({
        state: "ready",
        origin: "http://127.0.0.1:43123",
      }),
      onServerStatus: () => 1,
      offServerStatus: vi.fn<() => void>(),
      openExternal: openExternalMock,
      openPath: openPathMock,
    };
    prepareLocalOpenMock.mockResolvedValue({
      path: "/tmp/sessions/sess-1/artifacts/open/rev-2/deck.pptx",
    });
    const baseDetail = makeDetail([1, 2]);
    const officeRev: ArtifactRevision = {
      ...baseDetail.currentRevision,
      entryPath: "deck.pptx",
      files: [
        {
          relativePath: "deck.pptx",
          sha256: "f".repeat(64),
          bytes: 512,
          mediaType:
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        },
      ],
    };
    getArtifactMock.mockResolvedValue({
      ...baseDetail,
      title: "Q4 Deck",
      kind: "office",
      currentRevision: officeRev,
      revisions: [baseDetail.revisions[0]!, officeRev],
    });

    const mounted = mountWithQuery(
      <ArtifactPage artifactId="art-1" sessionId="sess-1" />
    );
    await waitForUi(() => {
      expect(
        mounted.container.querySelector(
          'button[aria-label="Open with system app"]'
        )
      ).not.toBeNull();
    });

    const openBtn = mounted.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Open with system app"]'
    );
    act(() => {
      openBtn!.click();
    });

    await waitForUi(() => {
      expect(openPathMock).toHaveBeenCalledWith(
        "/tmp/sessions/sess-1/artifacts/open/rev-2/deck.pptx"
      );
    });
    expect(prepareLocalOpenMock).toHaveBeenCalledWith({
      artifactId: "art-1",
      revisionId: "rev-2",
    });
    expect(openExternalMock).not.toHaveBeenCalled();
    mounted.unmount();
  });
});
