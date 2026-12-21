// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type * as RouterModule from "@tanstack/react-router";
import type {
  ArtifactDetail,
  ArtifactKind,
  ArtifactRevision,
  ArtifactSummary,
  BotArtifactItem,
} from "@workspace/agent-client";
import type * as ToastModule from "@workspace/ui/components/toast";
import type * as OrpcModule from "@workspace/ui/lib/orpc";
import type {
  Response as HappyDomResponse,
  Window as HappyDomWindow,
} from "happy-dom";
import type * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ArtifactPage } from "../src/blocks/artifact-page";
import { BotArtifactsSection } from "../src/blocks/bots/bot-artifacts-section";
import type * as BotSettingsModule from "../src/blocks/bots/bot-settings-context";
import {
  artifactHtmlAddressUrl,
  artifactPageUrl,
} from "../src/blocks/preview/artifact-url";
import { ArtifactTabView } from "../src/blocks/session-panel/artifact-tab-view";
import { ArtifactsView } from "../src/blocks/session-panel/artifacts-view";
import type { ArtifactTabState } from "../src/blocks/session-panel/tabs";
import { invalidateArtifacts } from "../src/lib/artifacts-changed";
import "../src/i18n";

type ArtifactDetailWithLocal = ArtifactDetail & {
  readonly localEntryPaths: Record<string, string>;
};

const {
  adoptIntoSessionMock,
  archiveMock,
  deleteArtifactMock,
  deleteRevisionMock,
  getArtifactMock,
  listArtifactsMock,
  listByBotMock,
  navigateMock,
  prepareLocalOpenMock,
  restoreMock,
  toastErrorMock,
  toastSuccessMock,
} = vi.hoisted(() => ({
  adoptIntoSessionMock:
    vi.fn<
      (input: {
        sourceArtifactId: string;
        sourceRevisionId: string;
        botId: string;
      }) => Promise<{ sessionId: string }>
    >(),
  archiveMock:
    vi.fn<
      (input: { artifactId: string; archived: boolean }) => Promise<void>
    >(),
  deleteArtifactMock: vi.fn<(input: { artifactId: string }) => Promise<void>>(),
  deleteRevisionMock:
    vi.fn<
      (input: { artifactId: string; revisionId: string }) => Promise<void>
    >(),
  getArtifactMock:
    vi.fn<
      (input: { artifactId: string }) => Promise<ArtifactDetailWithLocal>
    >(),
  listArtifactsMock: vi.fn<
    (input: { sessionId: string; includeArchived?: boolean }) => Promise<{
      artifacts: ArtifactSummary[];
    }>
  >(),
  listByBotMock: vi.fn<
    (input: {
      botId: string;
      kind?: ArtifactKind;
      includeArchived?: boolean;
    }) => Promise<{
      artifacts: BotArtifactItem[];
    }>
  >(),
  navigateMock: vi.fn<(input: unknown) => Promise<void>>(),
  prepareLocalOpenMock:
    vi.fn<
      (input: {
        artifactId: string;
        revisionId: string;
      }) => Promise<{ path: string }>
    >(),
  restoreMock: vi.fn<
    (input: { artifactId: string; revisionId: string }) => Promise<{
      restoredPath: string;
      fileCount: number;
    }>
  >(),
  toastErrorMock: vi.fn<(title: string, options?: unknown) => void>(),
  toastSuccessMock: vi.fn<(title: string, options?: unknown) => void>(),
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
      useRouter: () => ({}),
    }) as unknown as typeof RouterModule
);

vi.mock(
  import("@workspace/ui/components/toast"),
  () =>
    ({
      toast: { error: toastErrorMock, success: toastSuccessMock },
    }) as unknown as typeof ToastModule
);

vi.mock(
  import("@workspace/ui/lib/orpc"),
  () =>
    ({
      client: {
        artifact: {
          adoptIntoSession: adoptIntoSessionMock,
          archive: archiveMock,
          delete: deleteArtifactMock,
          deleteRevision: deleteRevisionMock,
          get: getArtifactMock,
          list: listArtifactsMock,
          listByBot: listByBotMock,
          prepareLocalOpen: prepareLocalOpenMock,
          restore: restoreMock,
        },
      },
    }) as unknown as typeof OrpcModule
);

vi.mock(
  import("../src/blocks/bots/bot-settings-context"),
  () =>
    ({
      useBotSettings: () => ({ bot: { id: "bot-1" } }),
    }) as unknown as typeof BotSettingsModule
);

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// happy-dom does not load iframe pages by default. These tests only inspect the
// iframe URL, so a stub page keeps the expected log noise out of the test run.
const happyDom = (window as unknown as HappyDomWindow).happyDOM;
happyDom.settings.enableIframePageLoading = true;
happyDom.settings.fetch.interceptor = {
  beforeAsyncRequest: () =>
    Promise.resolve(
      new Response("<!doctype html><html><body></body></html>", {
        headers: { "content-type": "text/html" },
      }) as unknown as HappyDomResponse
    ),
};

type DetailOptions = {
  readonly kind?: ArtifactKind;
  readonly sessionId?: string;
  readonly title?: string;
};

function makeRevision(
  artifactId: string,
  num: number,
  kind: ArtifactKind = "html",
  sessionId = "sess-1"
): ArtifactRevision {
  const isHtml = kind === "html";
  const relativePath = isHtml ? "index.html" : "notes.md";
  return {
    id: `${artifactId}-rev-${num}`,
    artifactId,
    sessionId,
    revisionNumber: num,
    turnId: `turn-${num}`,
    stepId: `step-${num}`,
    toolCallId: `tc-${num}`,
    description: `Revision ${num}`,
    entryPath: relativePath,
    sourcePath: isHtml ? "site" : null,
    totalBytes: 120 * num,
    fileCount: 1,
    files: [
      {
        relativePath,
        sha256: String(num).repeat(64).slice(0, 64),
        bytes: 120 * num,
        mediaType: isHtml
          ? "text/html; charset=utf-8"
          : "text/markdown; charset=utf-8",
      },
    ],
    createdAt: 1000 * num,
  };
}

function makeDetail(
  artifactId = "art-1",
  revisionNumbers: readonly number[] = [1, 2],
  options: DetailOptions = {}
): ArtifactDetailWithLocal {
  const kind = options.kind ?? "html";
  const sessionId = options.sessionId ?? "sess-1";
  const revisions = revisionNumbers.map((num) =>
    makeRevision(artifactId, num, kind, sessionId)
  );
  const current = revisions.at(-1)!;
  const localEntryPaths: Record<string, string> = {};
  for (const rev of revisions) {
    localEntryPaths[rev.id] = `/tmp/${rev.id}`;
  }
  return {
    id: artifactId,
    sessionId,
    botId: "bot-1",
    key: artifactId,
    title: options.title ?? `Artifact ${artifactId}`,
    kind,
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

function makeBotItem(detail: ArtifactDetail): BotArtifactItem {
  return {
    ...makeSummary(detail),
    sessionTitle: "Main Session",
    sessionKind: "main",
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

async function settleUi() {
  for (let tick = 0; tick < 4; tick += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    });
  }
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
  const render = (nextNode: React.ReactNode) => {
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          {nextNode}
        </QueryClientProvider>
      );
    });
  };
  render(node);
  return {
    container,
    queryClient,
    render,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function listRows(container: HTMLElement, part = "artifact-list") {
  return [
    ...container.querySelectorAll<HTMLButtonElement>(
      `[data-part="${part}"] button`
    ),
  ];
}

function listRow(
  container: HTMLElement,
  title: string,
  part = "artifact-list"
) {
  const row = listRows(container, part).find((button) =>
    button.textContent?.includes(title)
  );
  if (!row) {
    throw new Error(`Missing artifact list row: ${title}`);
  }
  return row;
}

function tabButtons(container: HTMLElement) {
  return [
    ...container.querySelectorAll<HTMLButtonElement>(
      '[data-part="artifact-detail-tabs"] [role="tab"]'
    ),
  ];
}

function tabButton(container: HTMLElement, title: string) {
  const tab = tabButtons(container).find((button) =>
    button.textContent?.includes(title)
  );
  if (!tab) {
    throw new Error(`Missing artifact detail tab: ${title}`);
  }
  return tab;
}

function closeTabButton(container: HTMLElement, title: string) {
  const tab = tabButton(container, title);
  const close = tab.parentElement?.querySelector<HTMLButtonElement>(
    'button[aria-label^="Close the"]'
  );
  if (!close) {
    throw new Error(`Missing close button for artifact tab: ${title}`);
  }
  return close;
}

function detailElements(container: HTMLElement) {
  return [
    ...container.querySelectorAll<HTMLElement>('[data-part="artifact-detail"]'),
  ];
}

function activeDetail(container: HTMLElement) {
  const detail = detailElements(container).find(
    (element) => element.closest(".hidden") === null
  );
  if (!detail) {
    throw new Error("Missing visible artifact detail view");
  }
  return detail;
}

function detailIframeSrc(container: HTMLElement): string {
  return iframeSrcIn(activeDetail(container));
}

function iframeSrcIn(root: ParentNode): string {
  return root.querySelector("iframe")?.getAttribute("src") ?? "";
}

function htmlUrlInput(container: HTMLElement) {
  const input = activeDetail(container).querySelector<HTMLInputElement>(
    'input[aria-label="HTML URL"]'
  );
  if (!input) {
    throw new Error("Missing HTML URL input");
  }
  return input;
}

async function waitForRows(
  container: HTMLElement,
  count: number,
  part = "artifact-list"
) {
  await waitForUi(() => {
    expect(listRows(container, part)).toHaveLength(count);
  });
}

async function waitForIframeIn(getRoot: () => ParentNode, fragment: string) {
  await waitForUi(() => {
    expect(iframeSrcIn(getRoot())).toContain(fragment);
  });
}

async function waitForIframe(container: HTMLElement, fragment: string) {
  await waitForIframeIn(() => activeDetail(container), fragment);
}

async function waitForDetailCount(container: HTMLElement, count: number) {
  await waitForUi(() => {
    expect(detailElements(container)).toHaveLength(count);
  });
}

function click(element: HTMLElement) {
  act(() => {
    element.click();
  });
}

function buttonWithText(container: HTMLElement, text: string) {
  const button = [
    ...container.querySelectorAll<HTMLButtonElement>("button"),
  ].find((candidate) => candidate.textContent === text);
  if (!button) {
    throw new Error(`Missing button: ${text}`);
  }
  return button;
}

function setupHtmlArtifacts(
  details: ArtifactDetailWithLocal[],
  overrides?: {
    readonly listByBot?: BotArtifactItem[];
  }
) {
  let current = [...details];
  listArtifactsMock.mockImplementation(() =>
    Promise.resolve().then(() => ({ artifacts: current.map(makeSummary) }))
  );
  listByBotMock.mockImplementation(() =>
    Promise.resolve().then(() => ({
      artifacts:
        overrides?.listByBot ?? current.map((detail) => makeBotItem(detail)),
    }))
  );
  getArtifactMock.mockImplementation(({ artifactId }) => {
    const detail = current.find((item) => item.id === artifactId);
    return detail
      ? Promise.resolve(detail)
      : Promise.reject(new Error(`Artifact not found: ${artifactId}`));
  });
  deleteArtifactMock.mockImplementation(({ artifactId }) => {
    current = current.filter((item) => item.id !== artifactId);
    return Promise.resolve();
  });
  deleteRevisionMock.mockImplementation(({ artifactId, revisionId }) => {
    current = current.map((item) => {
      if (item.id !== artifactId) {
        return item;
      }
      const numbers = item.revisions
        .filter((rev) => rev.id !== revisionId)
        .map((rev) => rev.revisionNumber);
      return makeDetail(artifactId, numbers, {
        kind: item.kind,
        sessionId: item.sessionId,
        title: item.title,
      });
    });
    return Promise.resolve();
  });
  return {
    dropRevision(artifactId: string, revisionNumber: number) {
      current = current.map((item) =>
        item.id === artifactId
          ? makeDetail(
              artifactId,
              item.revisions
                .filter((rev) => rev.revisionNumber !== revisionNumber)
                .map((rev) => rev.revisionNumber),
              { kind: item.kind, sessionId: item.sessionId, title: item.title }
            )
          : item
      );
    },
    setDetails(next: ArtifactDetailWithLocal[]) {
      current = [...next];
    },
  };
}

const noopRequest = (): void => undefined;

describe("Artifacts list-first workspace", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete window.aifyDesktop;
    prepareLocalOpenMock.mockResolvedValue({ path: "/tmp/open" });
    restoreMock.mockResolvedValue({ fileCount: 1, restoredPath: "site" });
    archiveMock.mockResolvedValue();
    adoptIntoSessionMock.mockResolvedValue({ sessionId: "sess-new" });
    navigateMock.mockResolvedValue();
  });

  afterEach(() => {
    delete window.aifyDesktop;
    document.body.innerHTML = "";
  });

  test("the Artifacts tab is a full-width list without details, selection, or version badges", async () => {
    setupHtmlArtifacts([
      makeDetail("art-1", [1, 2], { title: "Landing Page" }),
      makeDetail("art-2", [1], { title: "Notes", kind: "markdown" }),
    ]);
    const onOpenArtifact = vi.fn<(artifact: ArtifactTabState) => void>();
    const mounted = mountWithQuery(
      <ArtifactsView
        onDismissRequest={noopRequest}
        onOpenArtifact={onOpenArtifact}
        sessionId="sess-1"
      />
    );
    await waitForRows(mounted.container, 2);
    await settleUi();
    const rows = listRows(mounted.container);
    expect({
      detailsInsideList: mounted.container.querySelectorAll(
        '[data-part="artifact-detail"], [data-part="artifact-detail-tabs"]'
      ).length,
      selectedRows: mounted.container.querySelectorAll('[aria-current="true"]')
        .length,
      rowHasTitles: rows.every((row, index) =>
        row.textContent?.includes(["Landing Page", "Notes"][index] ?? "")
      ),
      rowHasKindAndSize: rows.every((row, index) =>
        row.textContent?.includes(
          ["Interactive · 240 B", "Markdown · 120 B"][index] ?? ""
        )
      ),
      rowHasVersionBadge: rows.some(
        (row) =>
          row.textContent?.includes("v1") || row.textContent?.includes("v2")
      ),
      tabsOpened: onOpenArtifact.mock.calls.length,
    }).toStrictEqual({
      detailsInsideList: 0,
      selectedRows: 0,
      rowHasTitles: true,
      rowHasKindAndSize: true,
      rowHasVersionBadge: false,
      tabsOpened: 0,
    });
    mounted.unmount();
  });

  test("clicking a list row asks the session panel to open a sibling artifact detail tab", async () => {
    setupHtmlArtifacts([
      makeDetail("art-1", [1, 2], { title: "Landing Page" }),
    ]);
    const onOpenArtifact = vi.fn<(artifact: ArtifactTabState) => void>();
    const mounted = mountWithQuery(
      <ArtifactsView
        onDismissRequest={noopRequest}
        onOpenArtifact={onOpenArtifact}
        sessionId="sess-1"
      />
    );
    await waitForRows(mounted.container, 1);
    click(listRow(mounted.container, "Landing Page"));
    await waitForUi(() => {
      expect(onOpenArtifact).toHaveBeenCalledOnce();
    });
    expect(onOpenArtifact.mock.calls[0]?.[0]).toStrictEqual({
      artifactId: "art-1",
      kind: "html",
      title: "Landing Page",
    });
    expect({
      details: detailElements(mounted.container).length,
      selectedRows: mounted.container.querySelectorAll('[aria-current="true"]')
        .length,
    }).toStrictEqual({ details: 0, selectedRows: 0 });
    mounted.unmount();
  });

  test("a request for an old revision highlights its list row first, then opens a pinned target", async () => {
    setupHtmlArtifacts([
      makeDetail("art-1", [1, 2, 3], { title: "Landing Page" }),
      makeDetail("art-2", [1], { title: "Other" }),
    ]);
    const onOpenArtifact = vi.fn<(artifact: ArtifactTabState) => void>();
    const mounted = mountWithQuery(
      <ArtifactsView
        onDismissRequest={noopRequest}
        onOpenArtifact={onOpenArtifact}
        request={{ artifactId: "art-1", revisionNumber: 1 }}
        sessionId="sess-1"
      />
    );
    await waitForRows(mounted.container, 2);
    await waitForUi(() => {
      expect(
        listRow(mounted.container, "Landing Page").getAttribute("aria-current")
      ).toBe("true");
    });
    expect({
      otherSelected:
        listRow(mounted.container, "Other").getAttribute("aria-current") ??
        null,
      tabs: onOpenArtifact.mock.calls.length,
    }).toStrictEqual({ otherSelected: null, tabs: 0 });

    click(listRow(mounted.container, "Landing Page"));
    await waitForUi(() => {
      expect(onOpenArtifact).toHaveBeenCalledOnce();
    });
    expect(onOpenArtifact.mock.calls[0]?.[0]).toStrictEqual({
      artifactId: "art-1",
      kind: "html",
      pinnedRevisionNumber: 1,
      title: "Landing Page",
    });
    mounted.unmount();
  });

  test("a request for the current latest revision opens without a pinned old revision", async () => {
    setupHtmlArtifacts([
      makeDetail("art-1", [1, 2], { title: "Report", kind: "markdown" }),
    ]);
    const onOpenArtifact = vi.fn<(artifact: ArtifactTabState) => void>();
    const mounted = mountWithQuery(
      <ArtifactsView
        onDismissRequest={noopRequest}
        onOpenArtifact={onOpenArtifact}
        request={{ artifactId: "art-1", revisionNumber: 2 }}
        sessionId="sess-1"
      />
    );
    await waitForRows(mounted.container, 1);
    await waitForUi(() => {
      expect(
        listRow(mounted.container, "Report").getAttribute("aria-current")
      ).toBe("true");
    });
    click(listRow(mounted.container, "Report"));
    await waitForUi(() => {
      expect(onOpenArtifact).toHaveBeenCalledOnce();
    });
    expect(onOpenArtifact.mock.calls[0]?.[0]).toStrictEqual({
      artifactId: "art-1",
      kind: "markdown",
      title: "Report",
    });
    mounted.unmount();
  });

  test("a request for a deleted artifact shows the list and reports it unavailable", async () => {
    setupHtmlArtifacts([makeDetail("art-1", [1])]);
    const onOpenArtifact = vi.fn<(artifact: ArtifactTabState) => void>();
    const onDismissRequest = vi.fn<() => void>();
    const mounted = mountWithQuery(
      <ArtifactsView
        onDismissRequest={onDismissRequest}
        onOpenArtifact={onOpenArtifact}
        request={{ artifactId: "art-gone", revisionNumber: 1 }}
        sessionId="sess-1"
      />
    );
    await waitForRows(mounted.container, 1);
    await waitForUi(() => {
      expect(toastErrorMock).toHaveBeenCalledWith(
        "This Artifact is no longer available."
      );
    });
    expect({
      dismissed: onDismissRequest.mock.calls.length,
      selectedRows: mounted.container.querySelectorAll('[aria-current="true"]')
        .length,
      rows: listRows(mounted.container).length,
      tabs: onOpenArtifact.mock.calls.length,
    }).toStrictEqual({
      dismissed: 1,
      selectedRows: 0,
      rows: 1,
      tabs: 0,
    });
    mounted.unmount();
  });

  test("removing the request clears an unclicked request highlight", async () => {
    setupHtmlArtifacts([makeDetail("art-1", [1, 2], { title: "Landing" })]);
    const onOpenArtifact = vi.fn<(artifact: ArtifactTabState) => void>();
    const mounted = mountWithQuery(
      <ArtifactsView
        onDismissRequest={noopRequest}
        onOpenArtifact={onOpenArtifact}
        request={{ artifactId: "art-1", revisionNumber: 1 }}
        sessionId="sess-1"
      />
    );
    await waitForRows(mounted.container, 1);
    await waitForUi(() => {
      expect(
        listRow(mounted.container, "Landing").getAttribute("aria-current")
      ).toBe("true");
    });
    mounted.render(
      <ArtifactsView
        onDismissRequest={noopRequest}
        onOpenArtifact={onOpenArtifact}
        sessionId="sess-1"
      />
    );
    await waitForUi(() => {
      expect(
        mounted.container.querySelectorAll('[aria-current="true"]')
      ).toHaveLength(0);
    });
    mounted.unmount();
  });

  test("a newly requested artifact while the list is active replaces the highlight", async () => {
    setupHtmlArtifacts([
      makeDetail("art-1", [1], { title: "One" }),
      makeDetail("art-2", [1], { title: "Two" }),
    ]);
    const onOpenArtifact = vi.fn<(artifact: ArtifactTabState) => void>();
    const mounted = mountWithQuery(
      <ArtifactsView
        onDismissRequest={noopRequest}
        onOpenArtifact={onOpenArtifact}
        request={{ artifactId: "art-1", revisionNumber: 1 }}
        sessionId="sess-1"
      />
    );
    await waitForUi(() => {
      expect(
        listRow(mounted.container, "One").getAttribute("aria-current")
      ).toBe("true");
    });
    mounted.render(
      <ArtifactsView
        onDismissRequest={noopRequest}
        onOpenArtifact={onOpenArtifact}
        request={{ artifactId: "art-2", revisionNumber: 1 }}
        sessionId="sess-1"
      />
    );
    await waitForUi(() => {
      expect(
        listRow(mounted.container, "Two").getAttribute("aria-current")
      ).toBe("true");
    });
    expect(
      listRow(mounted.container, "One").getAttribute("aria-current")
    ).toBeNull();
    mounted.unmount();
  });
});

describe("Artifact detail as a sibling panel tab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete window.aifyDesktop;
    prepareLocalOpenMock.mockResolvedValue({ path: "/tmp/open" });
    restoreMock.mockResolvedValue({ fileCount: 1, restoredPath: "site" });
    archiveMock.mockResolvedValue();
  });

  afterEach(() => {
    delete window.aifyDesktop;
    document.body.innerHTML = "";
  });

  test("renders the existing HTML detail controls and actions at panel level", async () => {
    setupHtmlArtifacts([
      makeDetail("art-1", [1, 2], { title: "Landing Page" }),
    ]);
    const onCloseTab = vi.fn<() => void>();
    const onPinCleared = vi.fn<() => void>();
    const mounted = mountWithQuery(
      <ArtifactTabView
        active
        artifact={{ artifactId: "art-1", kind: "html", title: "Landing Page" }}
        onCloseTab={onCloseTab}
        onPinCleared={onPinCleared}
        sessionId="sess-1"
      />
    );
    await waitForIframe(
      mounted.container,
      "/api/artifact/sess-1/art-1-rev-2/index.html"
    );
    const detail = activeDetail(mounted.container);
    const query = (selector: string) => detail.querySelector(selector);
    expect({
      part: detail.dataset.part,
      iframeSrc: detailIframeSrc(mounted.container),
      htmlUrl: htmlUrlInput(mounted.container).value,
      download: query('a[aria-label="Download"]') !== null,
      deleteRevision:
        query('button[aria-label="Delete this revision"]') !== null,
      reload: query('button[aria-label="Reload"]') !== null,
      previewMode: buttonWithText(mounted.container, "Preview").getAttribute(
        "aria-pressed"
      ),
      sourceMode: buttonWithText(mounted.container, "Source").getAttribute(
        "aria-pressed"
      ),
      hiddenActions: [
        "Restore to workspace",
        "Archive",
        "Show archived",
        "Hide list",
        "Full screen",
        "Open in new tab",
      ].filter((name) => query(`[aria-label="${name}"]`) !== null),
    }).toStrictEqual({
      part: "artifact-detail",
      iframeSrc:
        "http://localhost:3000/api/artifact/sess-1/art-1-rev-2/index.html",
      htmlUrl:
        "http://localhost:3000/api/artifact/sess-1/art-1-rev-2/index.html",
      download: true,
      deleteRevision: true,
      reload: true,
      previewMode: "true",
      sourceMode: "false",
      hiddenActions: [],
    });
    mounted.unmount();
  });

  test("a pinned old revision stays on that version while newer revisions arrive", async () => {
    const ui = setupHtmlArtifacts([makeDetail("art-1", [1, 2, 3])]);
    const onCloseTab = vi.fn<() => void>();
    const onPinCleared = vi.fn<() => void>();
    const mounted = mountWithQuery(
      <ArtifactTabView
        active
        artifact={{
          artifactId: "art-1",
          kind: "html",
          pinnedRevisionNumber: 1,
          title: "Artifact art-1",
        }}
        onCloseTab={onCloseTab}
        onPinCleared={onPinCleared}
        sessionId="sess-1"
      />
    );
    await waitForIframe(mounted.container, "/art-1-rev-1/index.html");
    ui.setDetails([makeDetail("art-1", [1, 2, 3, 4])]);
    act(() => {
      invalidateArtifacts(mounted.queryClient, {
        artifactId: "art-1",
        sessionId: "sess-1",
      });
    });
    await settleUi();
    expect({
      iframe: detailIframeSrc(mounted.container),
      cleared: onPinCleared.mock.calls.length,
    }).toStrictEqual({
      iframe:
        "http://localhost:3000/api/artifact/sess-1/art-1-rev-1/index.html",
      cleared: 0,
    });
    mounted.unmount();
  });

  test("a missing pinned revision falls back to latest and clears the pin once", async () => {
    setupHtmlArtifacts([makeDetail("art-1", [2, 3])]);
    const onPinCleared = vi.fn<() => void>();
    const mounted = mountWithQuery(
      <ArtifactTabView
        active
        artifact={{
          artifactId: "art-1",
          kind: "html",
          pinnedRevisionNumber: 1,
          title: "Artifact art-1",
        }}
        onCloseTab={vi.fn<() => void>()}
        onPinCleared={onPinCleared}
        sessionId="sess-1"
      />
    );
    await waitForIframe(mounted.container, "/art-1-rev-3/index.html");
    await waitForUi(() => {
      expect(onPinCleared).toHaveBeenCalledOnce();
    });
    expect(toastErrorMock).toHaveBeenCalledWith(
      "That revision is no longer available. Opened the latest revision."
    );
    mounted.unmount();
  });

  test("an inactive detail tab waits for activation before refetching a new latest revision", async () => {
    const ui = setupHtmlArtifacts([makeDetail("art-1", [1])]);
    const props = {
      artifact: {
        artifactId: "art-1",
        kind: "html" as const,
        title: "Artifact art-1",
      },
      onCloseTab: vi.fn<() => void>(),
      onPinCleared: vi.fn<() => void>(),
      sessionId: "sess-1",
    };
    const mounted = mountWithQuery(<ArtifactTabView active {...props} />);
    await waitForIframe(mounted.container, "art-1-rev-1");
    mounted.render(<ArtifactTabView active={false} {...props} />);
    ui.setDetails([makeDetail("art-1", [1, 2])]);
    act(() => {
      invalidateArtifacts(mounted.queryClient, {
        artifactId: "art-1",
        sessionId: "sess-1",
      });
    });
    await settleUi();
    expect(detailIframeSrc(mounted.container)).toBe(
      "http://localhost:3000/api/artifact/sess-1/art-1-rev-1/index.html"
    );
    mounted.render(<ArtifactTabView active {...props} />);
    await waitForIframe(mounted.container, "art-1-rev-2");
    expect(detailIframeSrc(mounted.container)).toBe(
      "http://localhost:3000/api/artifact/sess-1/art-1-rev-2/index.html"
    );
    mounted.unmount();
  });

  test("deleting a revision stays in the detail and deleting the last artifact closes its tab", async () => {
    setupHtmlArtifacts([makeDetail("art-1", [1, 2])]);
    const onCloseTab = vi.fn<() => void>();
    const onPinCleared = vi.fn<() => void>();
    const mounted = mountWithQuery(
      <ArtifactTabView
        active
        artifact={{
          artifactId: "art-1",
          kind: "html",
          title: "Artifact art-1",
        }}
        onCloseTab={onCloseTab}
        onPinCleared={onPinCleared}
        sessionId="sess-1"
      />
    );
    await waitForIframe(mounted.container, "/art-1-rev-2/index.html");
    click(
      activeDetail(mounted.container).querySelector<HTMLButtonElement>(
        'button[aria-label="Delete this revision"]'
      )!
    );
    await waitForIframe(mounted.container, "/art-1-rev-1/index.html");
    expect({
      closeCalls: onCloseTab.mock.calls.length,
      detailPresent:
        mounted.container.querySelector('[data-part="artifact-detail"]') !==
        null,
      deleteRevisionCalls: deleteRevisionMock.mock.calls.length,
    }).toStrictEqual({
      closeCalls: 0,
      detailPresent: true,
      deleteRevisionCalls: 1,
    });

    click(
      activeDetail(mounted.container).querySelector<HTMLButtonElement>(
        'button[aria-label="Delete artifact"]'
      )!
    );
    await waitForUi(() => {
      expect(onCloseTab).toHaveBeenCalledOnce();
    });
    expect({
      deleteArtifactCalls: deleteArtifactMock.mock.calls.map(
        ([input]) => input
      ),
      deleteRevisionCalls: deleteRevisionMock.mock.calls.map(
        ([input]) => input
      ),
    }).toStrictEqual({
      deleteArtifactCalls: [{ artifactId: "art-1" }],
      deleteRevisionCalls: [{ artifactId: "art-1", revisionId: "art-1-rev-2" }],
    });
    mounted.unmount();
  });

  test("Bot portfolio starts on the list, opens tabs beside it, and closes them without losing the list", async () => {
    setupHtmlArtifacts([
      makeDetail("art-1", [1], { title: "Bot One" }),
      makeDetail("art-2", [1], { title: "Bot Two" }),
    ]);
    const mounted = mountWithQuery(<BotArtifactsSection />);
    await waitForRows(mounted.container, 2, "bot-artifact-list");
    await settleUi();
    expect({
      details: detailElements(mounted.container).length,
      selectedRows: mounted.container.querySelectorAll('[aria-current="true"]')
        .length,
      rowHasVersion: listRow(
        mounted.container,
        "Bot One",
        "bot-artifact-list"
      ).textContent?.includes("v1"),
    }).toStrictEqual({ details: 0, selectedRows: 0, rowHasVersion: false });

    click(listRow(mounted.container, "Bot One", "bot-artifact-list"));
    await waitForIframe(mounted.container, "art-1-rev-1");
    click(listRow(mounted.container, "Bot Two", "bot-artifact-list"));
    await waitForIframe(mounted.container, "art-2-rev-1");
    expect({
      tabs: tabButtons(mounted.container).map((tab) => tab.textContent),
      activeDetail: activeDetail(mounted.container).dataset.artifactId,
      listPresent:
        mounted.container.querySelector('[data-part="bot-artifact-list"]') !==
        null,
      download:
        activeDetail(mounted.container).querySelector(
          'a[aria-label="Download"]'
        ) !== null,
      labels: [
        ...activeDetail(mounted.container).querySelectorAll("button"),
      ].flatMap((button) =>
        button.textContent && button.textContent.length > 0
          ? [button.textContent]
          : []
      ),
    }).toStrictEqual({
      tabs: ["Bot One", "Bot Two"],
      activeDetail: "art-2",
      listPresent: true,
      download: true,
      labels: ["Preview", "Source", "Open session", "Continue in new session"],
    });

    click(tabButton(mounted.container, "Bot One"));
    click(listRow(mounted.container, "Bot Two", "bot-artifact-list"));
    expect(tabButtons(mounted.container)).toHaveLength(2);
    click(closeTabButton(mounted.container, "Bot Two"));
    await waitForUi(() => {
      expect(activeDetail(mounted.container).dataset.artifactId).toBe("art-1");
    });
    click(closeTabButton(mounted.container, "Bot One"));
    await waitForDetailCount(mounted.container, 0);
    expect(
      mounted.container
        .querySelector('[data-part="bot-artifact-list"]')
        ?.className.includes("flex-1")
    ).toBeTruthy();
    mounted.unmount();
  });

  test("HTML addresses use the Desktop server HTTP URL when available", () => {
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
    expect(artifactHtmlAddressUrl("sess-1", "art-1-rev-2", "index.html")).toBe(
      "http://127.0.0.1:43123/api/artifact/sess-1/art-1-rev-2/index.html"
    );
    delete window.aifyDesktop;
    expect(artifactHtmlAddressUrl("sess-1", "art-1-rev-2", "index.html")).toBe(
      new URL("api/artifact/sess-1/art-1-rev-2/index.html", document.baseURI)
        .href
    );
  });
});

describe(ArtifactPage, () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete window.aifyDesktop;
    prepareLocalOpenMock.mockResolvedValue({ path: "/tmp/open" });
    restoreMock.mockResolvedValue({ fileCount: 1, restoredPath: "site" });
    archiveMock.mockResolvedValue();
    adoptIntoSessionMock.mockResolvedValue({ sessionId: "sess-new" });
    navigateMock.mockResolvedValue();
  });

  afterEach(() => {
    delete window.aifyDesktop;
    document.body.innerHTML = "";
  });

  test("builds standalone URLs with optional revision and mode", () => {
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

  test("auto-follows latest revisions and holds a requested older revision", async () => {
    const ui = setupHtmlArtifacts([makeDetail("art-1", [1])]);
    const latest = mountWithQuery(
      <ArtifactPage artifactId="art-1" sessionId="sess-1" />
    );
    await waitForIframeIn(() => latest.container, "/art-1-rev-1/index.html");
    ui.setDetails([makeDetail("art-1", [1, 2])]);
    act(() => {
      void invalidateArtifacts(latest.queryClient, {
        sessionId: "sess-1",
        artifactId: "art-1",
      });
    });
    await waitForIframeIn(() => latest.container, "/art-1-rev-2/index.html");
    latest.unmount();

    const pinned = mountWithQuery(
      <ArtifactPage
        artifactId="art-1"
        requestedRevision={1}
        sessionId="sess-1"
      />
    );
    await waitForIframeIn(() => pinned.container, "/art-1-rev-1/index.html");
    ui.setDetails([makeDetail("art-1", [1, 2, 3])]);
    act(() => {
      void invalidateArtifacts(pinned.queryClient, {
        sessionId: "sess-1",
        artifactId: "art-1",
      });
    });
    await waitForUi(() => {
      const detail = pinned.queryClient.getQueryData<ArtifactDetail>([
        "artifact-detail",
        "art-1",
      ]);
      expect(
        detail?.revisions.map((revision) => revision.revisionNumber)
      ).toStrictEqual([1, 2, 3]);
    });
    expect(iframeSrcIn(pinned.container)).toContain("/art-1-rev-1/index.html");
    pinned.unmount();
  });

  test("rejects a path session id that does not own the Artifact", async () => {
    setupHtmlArtifacts([makeDetail("art-1", [1])]);
    const mounted = mountWithQuery(
      <ArtifactPage artifactId="art-1" sessionId="other-session" />
    );
    await waitForUi(() => {
      expect(
        mounted.container.querySelector('[data-part="artifact-missing"]')
      ).not.toBeNull();
      expect(mounted.container.querySelector("iframe")).toBeNull();
    });
    mounted.unmount();
  });

  test("shows the missing state when the requested revision is gone", async () => {
    setupHtmlArtifacts([makeDetail("art-1", [2, 3])]);
    const mounted = mountWithQuery(
      <ArtifactPage
        artifactId="art-1"
        requestedRevision={1}
        sessionId="sess-1"
      />
    );
    await waitForUi(() => {
      expect(
        mounted.container.querySelector('[data-part="artifact-missing"]')
      ).not.toBeNull();
      expect(mounted.container.querySelector("iframe")).toBeNull();
    });
    mounted.unmount();
  });

  test("shows the missing state when artifact.get fails", async () => {
    getArtifactMock.mockRejectedValue(new Error("not found"));
    const mounted = mountWithQuery(
      <ArtifactPage artifactId="art-1" sessionId="sess-1" />
    );
    await waitForUi(() => {
      expect(
        mounted.container.querySelector('[data-part="artifact-missing"]')
      ).not.toBeNull();
      expect(mounted.container.querySelector("iframe")).toBeNull();
    });
    mounted.unmount();
  });

  test("opens HTML and local Desktop Artifacts through their external paths", async () => {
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
    setupHtmlArtifacts([
      makeDetail("art-1", [1, 2], { title: "Landing Page" }),
    ]);
    const html = mountWithQuery(
      <ArtifactPage artifactId="art-1" sessionId="sess-1" />
    );
    await waitForUi(() => {
      expect(
        html.container.querySelector(
          'button[aria-label="Open with system app"]'
        )
      ).not.toBeNull();
    });
    click(
      html.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Open with system app"]'
      )!
    );
    await waitForUi(() => {
      expect(openExternalMock).toHaveBeenCalledWith(
        "http://127.0.0.1:43123/api/artifact/sess-1/art-1-rev-2/index.html"
      );
    });
    expect(prepareLocalOpenMock).not.toHaveBeenCalled();
    html.unmount();

    openExternalMock.mockClear();
    const baseDetail = makeDetail("art-1", [1, 2]);
    const officeRevision: ArtifactRevision = {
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
      currentRevision: officeRevision,
      revisions: [baseDetail.revisions[0]!, officeRevision],
    });
    prepareLocalOpenMock.mockResolvedValue({
      path: "/tmp/sessions/sess-1/artifacts/open/art-1-rev-2/deck.pptx",
    });
    const office = mountWithQuery(
      <ArtifactPage artifactId="art-1" sessionId="sess-1" />
    );
    await waitForUi(() => {
      expect(
        office.container.querySelector(
          'button[aria-label="Open with system app"]'
        )
      ).not.toBeNull();
    });
    click(
      office.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Open with system app"]'
      )!
    );
    await waitForUi(() => {
      expect(prepareLocalOpenMock).toHaveBeenCalledWith({
        artifactId: "art-1",
        revisionId: "art-1-rev-2",
      });
      expect(openPathMock).toHaveBeenCalledWith(
        "/tmp/sessions/sess-1/artifacts/open/art-1-rev-2/deck.pptx"
      );
    });
    expect(openExternalMock).not.toHaveBeenCalled();
    office.unmount();
  });

  test("invalidates the session, Detail, and Bot Artifact queries", async () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    await invalidateArtifacts(queryClient, {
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

  test("invalidates every Detail and Bot Artifacts for a session change", async () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    await invalidateArtifacts(queryClient, { sessionId: "sess-1" });
    expect(
      invalidate.mock.calls.map(([filters]) => filters?.queryKey)
    ).toStrictEqual([
      ["artifacts", "sess-1"],
      ["artifact-detail"],
      ["bot-artifacts"],
    ]);
  });

  test("toggles HTML source and reports the mode change", async () => {
    setupHtmlArtifacts([
      makeDetail("art-1", [1, 2], { title: "Landing Page" }),
    ]);
    const onModeChange = vi.fn<(mode: "preview" | "source") => void>();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response("<html><body>Page source</body></html>", { status: 200 })
      );
    const mounted = mountWithQuery(
      <ArtifactPage
        artifactId="art-1"
        onModeChange={onModeChange}
        sessionId="sess-1"
      />
    );
    try {
      await waitForIframeIn(() => mounted.container, "/art-1-rev-2/index.html");
      expect(
        buttonWithText(mounted.container, "Preview").getAttribute(
          "aria-pressed"
        )
      ).toBe("true");
      expect(
        buttonWithText(mounted.container, "Source").getAttribute("aria-pressed")
      ).toBe("false");
      click(buttonWithText(mounted.container, "Source"));
      await waitForUi(() => {
        expect(onModeChange).toHaveBeenLastCalledWith("source");
        expect(mounted.container.querySelector("iframe")).toBeNull();
      });
      expect(
        buttonWithText(mounted.container, "Source").getAttribute("aria-pressed")
      ).toBe("true");
      expect(
        buttonWithText(mounted.container, "Preview").getAttribute(
          "aria-pressed"
        )
      ).toBe("false");
      click(buttonWithText(mounted.container, "Preview"));
      await waitForIframeIn(() => mounted.container, "/art-1-rev-2/index.html");
      expect(onModeChange).toHaveBeenLastCalledWith("preview");
    } finally {
      fetchSpy.mockRestore();
      mounted.unmount();
    }
  });
});
