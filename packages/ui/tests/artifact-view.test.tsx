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
import type * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { BotArtifactsSection } from "../src/blocks/bots/bot-artifacts-section";
import type * as BotSettingsModule from "../src/blocks/bots/bot-settings-context";
import { artifactHtmlAddressUrl } from "../src/blocks/preview/artifact-url";
import { ArtifactsView } from "../src/blocks/session-panel/artifacts-view";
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

function typeInto(input: HTMLInputElement, value: string) {
  act(() => {
    Reflect.set(HTMLInputElement.prototype, "value", value, input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function submitForm(input: HTMLInputElement) {
  act(() => {
    input
      .closest("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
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
  return (
    activeDetail(container).querySelector("iframe")?.getAttribute("src") ?? ""
  );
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

async function waitForIframe(container: HTMLElement, fragment: string) {
  await waitForUi(() => {
    expect(detailIframeSrc(container)).toContain(fragment);
  });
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

  test("opens on a full-width list without details, selection, or version badges", async () => {
    setupHtmlArtifacts([makeDetail("art-1", [1, 2])]);
    const mounted = mountWithQuery(<ArtifactsView active sessionId="sess-1" />);
    await waitForRows(mounted.container, 1);
    await settleUi();
    const row = listRow(mounted.container, "Artifact art-1");
    expect({
      details: detailElements(mounted.container).length,
      iframe: mounted.container.querySelector("iframe"),
      listClass: mounted.container
        .querySelector('[data-part="artifact-list"]')
        ?.className.includes("flex-1"),
      schemaVersion:
        row.textContent?.includes("v1") || row.textContent?.includes("v2"),
      selectedRows: mounted.container.querySelectorAll('[aria-current="true"]')
        .length,
    }).toStrictEqual({
      details: 0,
      iframe: null,
      listClass: true,
      schemaVersion: false,
      selectedRows: 0,
    });
    mounted.unmount();
  });

  test("clicking a row opens an HTML detail beside the list with the existing actions", async () => {
    setupHtmlArtifacts([makeDetail("art-1", [1, 2])]);
    const mounted = mountWithQuery(<ArtifactsView active sessionId="sess-1" />);
    await waitForRows(mounted.container, 1);
    click(listRow(mounted.container, "Artifact art-1"));
    await waitForIframe(
      mounted.container,
      "/api/artifact/sess-1/art-1-rev-2/index.html"
    );
    const detail = activeDetail(mounted.container);
    const query = (selector: string) => detail.querySelector(selector);
    expect({
      activeDetail: detail.dataset.artifactId,
      iframeSrc: detailIframeSrc(mounted.container),
      htmlUrl: htmlUrlInput(mounted.container).value,
      listStillVisible:
        mounted.container.querySelector('[data-part="artifact-list"]') !== null,
      selectedRow: listRow(mounted.container, "Artifact art-1").getAttribute(
        "aria-current"
      ),
      download: query('a[aria-label="Download"]') !== null,
      deleteRevision:
        query('button[aria-label="Delete this revision"]') !== null,
      hiddenActions: [
        "Restore to workspace",
        "Archive",
        "Show archived",
        "Hide list",
        "Full screen",
        "Open in new tab",
      ].filter((name) => query(`[aria-label="${name}"]`) !== null),
      reload: query('button[aria-label="Reload"]') !== null,
      buttonsText: [...detail.querySelectorAll("button")].map(
        (button) => button.textContent ?? ""
      ),
    }).toStrictEqual({
      activeDetail: "art-1",
      iframeSrc:
        "http://localhost:3000/api/artifact/sess-1/art-1-rev-2/index.html",
      htmlUrl:
        "http://localhost:3000/api/artifact/sess-1/art-1-rev-2/index.html",
      listStillVisible: true,
      selectedRow: "true",
      download: true,
      deleteRevision: true,
      hiddenActions: [],
      reload: true,
      buttonsText: ["", ""],
    });
    mounted.unmount();
  });

  test("each new artifact adds a tab, repeat clicks reuse it, and per-tab URL state survives switches", async () => {
    setupHtmlArtifacts([makeDetail("art-1", [1]), makeDetail("art-2", [1])]);
    const mounted = mountWithQuery(<ArtifactsView active sessionId="sess-1" />);
    await waitForRows(mounted.container, 2);
    click(listRow(mounted.container, "Artifact art-1"));
    await waitForIframe(mounted.container, "art-1-rev-1");
    const input = htmlUrlInput(mounted.container);
    typeInto(input, "http://localhost:9999/custom.html");
    submitForm(input);
    await waitForUi(() => {
      expect(detailIframeSrc(mounted.container)).toBe(
        "http://localhost:9999/custom.html"
      );
    });

    click(listRow(mounted.container, "Artifact art-2"));
    await waitForIframe(mounted.container, "art-2-rev-1");
    click(tabButton(mounted.container, "Artifact art-1"));
    await waitForUi(() => {
      expect(detailIframeSrc(mounted.container)).toBe(
        "http://localhost:9999/custom.html"
      );
    });
    expect(htmlUrlInput(mounted.container).value).toBe(
      "http://localhost:9999/custom.html"
    );

    click(listRow(mounted.container, "Artifact art-1"));
    click(listRow(mounted.container, "Artifact art-2"));
    click(tabButton(mounted.container, "Artifact art-1"));
    expect({
      tabs: tabButtons(mounted.container).map((tab) => tab.textContent),
      activeTab: tabButtons(mounted.container).find(
        (tab) => tab.getAttribute("aria-selected") === "true"
      )?.textContent,
      activeDetail: activeDetail(mounted.container).dataset.artifactId,
      selectedRow: listRows(mounted.container)
        .find((row) => row.getAttribute("aria-current") === "true")
        ?.textContent?.includes("Artifact art-1"),
      detailCount: detailElements(mounted.container).length,
    }).toStrictEqual({
      tabs: ["Artifact art-1", "Artifact art-2"],
      activeTab: "Artifact art-1",
      activeDetail: "art-1",
      selectedRow: true,
      detailCount: 2,
    });
    mounted.unmount();
  });

  test("closing tabs activates the right neighbor, then the left, and the last closure returns the full list", async () => {
    setupHtmlArtifacts([
      makeDetail("art-1", [1]),
      makeDetail("art-2", [1]),
      makeDetail("art-3", [1]),
    ]);
    const mounted = mountWithQuery(<ArtifactsView active sessionId="sess-1" />);
    await waitForRows(mounted.container, 3);
    click(listRow(mounted.container, "Artifact art-1"));
    click(listRow(mounted.container, "Artifact art-2"));
    click(listRow(mounted.container, "Artifact art-3"));
    await waitForIframe(mounted.container, "art-3-rev-1");

    click(tabButton(mounted.container, "Artifact art-2"));
    await waitForUi(() => {
      expect(activeDetail(mounted.container).dataset.artifactId).toBe("art-2");
    });
    click(closeTabButton(mounted.container, "Artifact art-2"));
    await waitForUi(() => {
      expect(activeDetail(mounted.container).dataset.artifactId).toBe("art-3");
    });
    click(closeTabButton(mounted.container, "Artifact art-3"));
    await waitForUi(() => {
      expect(activeDetail(mounted.container).dataset.artifactId).toBe("art-1");
    });
    click(closeTabButton(mounted.container, "Artifact art-1"));
    await waitForDetailCount(mounted.container, 0);
    expect({
      tabs: tabButtons(mounted.container).length,
      listFullWidth: mounted.container
        .querySelector('[data-part="artifact-list"]')
        ?.className.includes("flex-1"),
      rowSelected: mounted.container.querySelectorAll('[aria-current="true"]')
        .length,
    }).toStrictEqual({ tabs: 0, listFullWidth: true, rowSelected: 0 });
    mounted.unmount();
  });

  test("leaving and re-entering the Artifacts view resets details to the list", async () => {
    setupHtmlArtifacts([makeDetail("art-1", [1])]);
    const mounted = mountWithQuery(<ArtifactsView active sessionId="sess-1" />);
    await waitForRows(mounted.container, 1);
    click(listRow(mounted.container, "Artifact art-1"));
    await waitForIframe(mounted.container, "art-1-rev-1");

    mounted.render(<ArtifactsView active={false} sessionId="sess-1" />);
    mounted.render(<ArtifactsView active sessionId="sess-1" />);
    await waitForDetailCount(mounted.container, 0);
    expect({
      tabs: tabButtons(mounted.container).length,
      selectedRows: mounted.container.querySelectorAll('[aria-current="true"]')
        .length,
      listFullWidth: mounted.container
        .querySelector('[data-part="artifact-list"]')
        ?.className.includes("flex-1"),
    }).toStrictEqual({ tabs: 0, selectedRows: 0, listFullWidth: true });
    mounted.unmount();
  });

  test("pinned old revision request highlights the list first, then opens v1 with a tab badge until closed", async () => {
    const ui = setupHtmlArtifacts([makeDetail("art-1", [1, 2, 3])]);
    const mounted = mountWithQuery(
      <ArtifactsView
        active
        request={{ artifactId: "art-1", nonce: 1, revisionNumber: 1 }}
        sessionId="sess-1"
      />
    );
    await waitForRows(mounted.container, 1);
    await waitForUi(() => {
      expect(
        listRow(mounted.container, "Artifact art-1").getAttribute(
          "aria-current"
        )
      ).toBe("true");
    });
    expect(detailElements(mounted.container)).toHaveLength(0);

    click(listRow(mounted.container, "Artifact art-1"));
    await waitForIframe(mounted.container, "/art-1-rev-1/index.html");
    expect({
      tab: tabButton(mounted.container, "Artifact art-1").textContent,
      activeDetail: activeDetail(mounted.container).dataset.artifactId,
    }).toStrictEqual({
      tab: "Artifact art-1v1",
      activeDetail: "art-1",
    });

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
      tab: tabButton(mounted.container, "Artifact art-1").textContent,
    }).toStrictEqual({
      iframe:
        "http://localhost:3000/api/artifact/sess-1/art-1-rev-1/index.html",
      tab: "Artifact art-1v1",
    });

    click(closeTabButton(mounted.container, "Artifact art-1"));
    await waitForDetailCount(mounted.container, 0);
    click(listRow(mounted.container, "Artifact art-1"));
    await waitForIframe(mounted.container, "/art-1-rev-4/index.html");
    expect(tabButton(mounted.container, "Artifact art-1").textContent).toBe(
      "Artifact art-1"
    );
    mounted.unmount();
  });

  test("a request for a deleted old revision opens latest and reports the missing version", async () => {
    setupHtmlArtifacts([makeDetail("art-1", [2, 3])]);
    const mounted = mountWithQuery(
      <ArtifactsView
        active
        request={{ artifactId: "art-1", nonce: 1, revisionNumber: 1 }}
        sessionId="sess-1"
      />
    );
    await waitForRows(mounted.container, 1);
    await waitForUi(() => {
      expect(
        listRow(mounted.container, "Artifact art-1").getAttribute(
          "aria-current"
        )
      ).toBe("true");
    });
    click(listRow(mounted.container, "Artifact art-1"));
    await waitForIframe(mounted.container, "/art-1-rev-3/index.html");
    await waitForUi(() => {
      expect(tabButton(mounted.container, "Artifact art-1").textContent).toBe(
        "Artifact art-1"
      );
    });
    expect(toastErrorMock).toHaveBeenCalledWith(
      "That revision is no longer available. Opened the latest revision."
    );
    mounted.unmount();
  });

  test("a request for the current latest behaves as a normal latest view and auto-follows", async () => {
    const ui = setupHtmlArtifacts([makeDetail("art-1", [1, 2])]);
    const mounted = mountWithQuery(
      <ArtifactsView
        active
        request={{ artifactId: "art-1", nonce: 1, revisionNumber: 2 }}
        sessionId="sess-1"
      />
    );
    await waitForRows(mounted.container, 1);
    await waitForUi(() => {
      expect(
        listRow(mounted.container, "Artifact art-1").getAttribute(
          "aria-current"
        )
      ).toBe("true");
    });
    click(listRow(mounted.container, "Artifact art-1"));
    await waitForIframe(mounted.container, "/art-1-rev-2/index.html");
    expect(tabButton(mounted.container, "Artifact art-1").textContent).toBe(
      "Artifact art-1"
    );

    ui.setDetails([makeDetail("art-1", [1, 2, 3])]);
    act(() => {
      invalidateArtifacts(mounted.queryClient, {
        artifactId: "art-1",
        sessionId: "sess-1",
      });
    });
    await waitForIframe(mounted.container, "/art-1-rev-3/index.html");
    expect(tabButton(mounted.container, "Artifact art-1").textContent).toBe(
      "Artifact art-1"
    );
    mounted.unmount();
  });

  test("a request for a deleted artifact shows the list and reports it unavailable", async () => {
    setupHtmlArtifacts([makeDetail("art-1", [1])]);
    const mounted = mountWithQuery(
      <ArtifactsView
        active
        request={{ artifactId: "art-gone", nonce: 1, revisionNumber: 1 }}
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
      details: detailElements(mounted.container).length,
      selectedRows: mounted.container.querySelectorAll('[aria-current="true"]')
        .length,
      rows: listRows(mounted.container).length,
    }).toStrictEqual({ details: 0, selectedRows: 0, rows: 1 });
    mounted.unmount();
  });

  test("a background detail waits for activation before following its new revision", async () => {
    const ui = setupHtmlArtifacts([
      makeDetail("art-1", [1]),
      makeDetail("art-2", [1]),
    ]);
    const mounted = mountWithQuery(<ArtifactsView active sessionId="sess-1" />);
    await waitForRows(mounted.container, 2);
    click(listRow(mounted.container, "Artifact art-1"));
    await waitForIframe(mounted.container, "art-1-rev-1");
    click(listRow(mounted.container, "Artifact art-2"));
    await waitForIframe(mounted.container, "art-2-rev-1");
    const callsBefore = getArtifactMock.mock.calls.filter(
      ([input]) => input.artifactId === "art-1"
    ).length;

    ui.setDetails([makeDetail("art-1", [1, 2]), makeDetail("art-2", [1])]);
    act(() => {
      invalidateArtifacts(mounted.queryClient, {
        artifactId: "art-1",
        sessionId: "sess-1",
      });
    });
    await settleUi();
    expect({
      calls: getArtifactMock.mock.calls.filter(
        ([input]) => input.artifactId === "art-1"
      ).length,
      activeIframe: detailIframeSrc(mounted.container),
    }).toStrictEqual({
      calls: callsBefore,
      activeIframe:
        "http://localhost:3000/api/artifact/sess-1/art-2-rev-1/index.html",
    });

    click(tabButton(mounted.container, "Artifact art-1"));
    await waitForIframe(mounted.container, "art-1-rev-2");
    expect(detailIframeSrc(mounted.container)).toBe(
      "http://localhost:3000/api/artifact/sess-1/art-1-rev-2/index.html"
    );
    mounted.unmount();
  });

  test("deleting one revision keeps the detail tab open on the remaining latest revision", async () => {
    setupHtmlArtifacts([makeDetail("art-1", [1, 2])]);
    const mounted = mountWithQuery(<ArtifactsView active sessionId="sess-1" />);
    await waitForRows(mounted.container, 1);
    click(listRow(mounted.container, "Artifact art-1"));
    await waitForIframe(mounted.container, "/art-1-rev-2/index.html");
    const deleteButton = activeDetail(
      mounted.container
    ).querySelector<HTMLButtonElement>(
      'button[aria-label="Delete this revision"]'
    )!;
    click(deleteButton);
    await waitForIframe(mounted.container, "/art-1-rev-1/index.html");
    expect({
      deleteCalls: deleteRevisionMock.mock.calls.map(([input]) => input),
      tabs: tabButtons(mounted.container).length,
      detail: activeDetail(mounted.container).dataset.artifactId,
      deleteLabel: activeDetail(mounted.container)
        .querySelector("button[aria-label^='Delete']")
        ?.getAttribute("aria-label"),
    }).toStrictEqual({
      deleteCalls: [{ artifactId: "art-1", revisionId: "art-1-rev-2" }],
      tabs: 1,
      detail: "art-1",
      deleteLabel: "Delete artifact",
    });
    mounted.unmount();
  });

  test("deleting a whole artifact closes its tab, focuses the right neighbor, and the last close returns the list", async () => {
    setupHtmlArtifacts([makeDetail("art-1", [1]), makeDetail("art-2", [1])]);
    const mounted = mountWithQuery(<ArtifactsView active sessionId="sess-1" />);
    await waitForRows(mounted.container, 2);
    click(listRow(mounted.container, "Artifact art-1"));
    click(listRow(mounted.container, "Artifact art-2"));
    await waitForIframe(mounted.container, "art-2-rev-1");
    click(tabButton(mounted.container, "Artifact art-1"));
    await waitForUi(() => {
      expect(activeDetail(mounted.container).dataset.artifactId).toBe("art-1");
    });
    const deleteArtifact = activeDetail(
      mounted.container
    ).querySelector<HTMLButtonElement>('button[aria-label="Delete artifact"]')!;
    click(deleteArtifact);
    await waitForUi(() => {
      expect(activeDetail(mounted.container).dataset.artifactId).toBe("art-2");
    });
    await waitForRows(mounted.container, 1);
    expect({
      tabs: tabButtons(mounted.container).map((tab) => tab.textContent),
      rows: listRows(mounted.container).map((row) =>
        row.textContent?.includes("Artifact art-1")
      ),
    }).toStrictEqual({
      tabs: ["Artifact art-2"],
      rows: [false],
    });

    click(
      activeDetail(mounted.container).querySelector<HTMLButtonElement>(
        'button[aria-label="Delete artifact"]'
      )!
    );
    await waitForDetailCount(mounted.container, 0);
    expect({
      tabs: tabButtons(mounted.container).length,
      rows: listRows(mounted.container).length,
      listFullWidth: mounted.container
        .querySelector('[data-part="artifact-list"]')
        ?.className.includes("flex-1"),
    }).toStrictEqual({ tabs: 0, rows: 0, listFullWidth: true });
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
      labels: ["Open session", "Continue in new session"],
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
