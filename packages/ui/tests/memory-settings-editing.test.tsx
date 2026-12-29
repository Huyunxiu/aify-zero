// @vitest-environment happy-dom

import {
  QueryCache,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import type * as RouterModule from "@tanstack/react-router";
import type {
  MemoryFileBody,
  MemoryFileEntry,
  MemoryState,
} from "@workspace/agent-client";
import type * as ToastModule from "@workspace/ui/components/toast";
import type * as OrpcModule from "@workspace/ui/lib/transport/orpc";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { MemorySettings } from "../src/blocks/settings/memory-settings";
import "../src/i18n";

const mocks = vi.hoisted(() => ({
  deleteFileMock: vi.fn<
    (input: { readonly path: string }) => Promise<{
      path: string;
      removed: boolean;
    }>
  >(),
  dreamMock: vi.fn<() => never>(),
  exportMarkdownMock: vi.fn<() => never>(),
  getSettingsMock: vi.fn<() => Promise<unknown>>(),
  listBotsMock: vi.fn<() => Promise<unknown>>(),
  listProjectsMock: vi.fn<() => Promise<unknown>>(),
  listRunsMock: vi.fn<() => Promise<unknown>>(),
  moveFileMock: vi.fn<() => never>(),
  navigateMock: vi.fn<() => never>(),
  readFileMock:
    vi.fn<(input: { readonly path: string }) => Promise<MemoryFileBody>>(),
  stateMock: vi.fn<() => Promise<MemoryState>>(),
  toastErrorMock: vi.fn<(title: string, options?: unknown) => void>(),
  updateSettingsMock: vi.fn<() => never>(),
  writeFileMock: vi.fn<() => never>(),
}));

vi.mock(
  import("@tanstack/react-router"),
  () =>
    ({
      useNavigate: () => mocks.navigateMock,
    }) as unknown as typeof RouterModule
);

vi.mock(
  import("@workspace/ui/components/toast"),
  () =>
    ({
      toast: { error: mocks.toastErrorMock },
    }) as unknown as typeof ToastModule
);

vi.mock(
  import("@workspace/ui/lib/transport/orpc"),
  () =>
    ({
      client: {
        bot: { list: mocks.listBotsMock },
        memory: {
          deleteFile: mocks.deleteFileMock,
          dream: mocks.dreamMock,
          exportMarkdown: mocks.exportMarkdownMock,
          listRuns: mocks.listRunsMock,
          moveFile: mocks.moveFileMock,
          readFile: mocks.readFileMock,
          state: mocks.stateMock,
          writeFile: mocks.writeFileMock,
        },
        project: { list: mocks.listProjectsMock },
        setting: {
          get: mocks.getSettingsMock,
          update: mocks.updateSettingsMock,
        },
      },
    }) as unknown as typeof OrpcModule
);

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const pendingServerFiles = new Map<string, string>();

function entryOf(path: string, content: string): MemoryFileEntry {
  return {
    scope: "operator",
    path,
    kind: "note",
    bytes: Buffer.byteLength(content, "utf-8"),
    updatedAt: 1_700_000_000_000,
  };
}

async function settleUi(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

async function waitForUi(condition: () => void): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    await settleUi();
    try {
      condition();
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`UI condition did not pass: ${String(lastError)}`);
}

describe("MemorySettings note deletion", () => {
  let container: HTMLDivElement | undefined;
  let root: ReturnType<typeof createRoot> | undefined;
  let queryClient: QueryClient | undefined;
  let queryErrors: unknown[];
  let readsAfterDelete: string[];
  let deleting: boolean;

  beforeEach(() => {
    vi.clearAllMocks();
    pendingServerFiles.clear();
    pendingServerFiles.set("seed.md", "# Seed note\n");
    pendingServerFiles.set("notes.md", "# Notes\n");
    queryErrors = [];
    readsAfterDelete = [];
    deleting = false;

    mocks.getSettingsMock.mockResolvedValue({
      memoryAutoDream: true,
      memoryEnabled: true,
      memoryModel: null,
      providers: [],
    });
    mocks.listBotsMock.mockResolvedValue({
      bots: [{ id: "default", name: "Default Bot" }],
    });
    mocks.listProjectsMock.mockResolvedValue({ projects: [] });
    mocks.listRunsMock.mockResolvedValue({ runs: [] });
    mocks.stateMock.mockImplementation(async (): Promise<MemoryState> => {
      await Promise.resolve();
      return {
        scope: "operator",
        scopeId: "operator",
        files: [...pendingServerFiles].map(([path, content]) =>
          entryOf(path, content)
        ),
        dreams: [],
        latestDream: null,
      };
    });
    mocks.readFileMock.mockImplementation(
      ({ path }: { readonly path: string }): Promise<MemoryFileBody> => {
        if (deleting) {
          readsAfterDelete.push(path);
        }
        const content = pendingServerFiles.get(path);
        if (content === undefined) {
          return Promise.reject(new Error("MEMORY_FILE_NOT_FOUND"));
        }
        return Promise.resolve({
          scope: "operator",
          path,
          content,
          truncated: false,
          totalLines: content.split("\n").length,
          bytes: Buffer.byteLength(content, "utf-8"),
        });
      }
    );
    mocks.deleteFileMock.mockImplementation(
      ({
        path,
      }: {
        readonly path: string;
      }): Promise<{ path: string; removed: boolean }> => {
        deleting = true;
        pendingServerFiles.delete(path);
        return Promise.resolve({ path, removed: true });
      }
    );
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    container?.remove();
    queryClient?.clear();
    root = undefined;
    container = undefined;
    queryClient = undefined;
  });

  test("deletes the active note without reading the removed path again", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
      queryCache: new QueryCache({
        onError: (error) => {
          queryErrors.push(error);
          mocks.toastErrorMock("Request failed", {
            description: error.message,
          });
        },
      }),
    });
    queryClient = client;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    act(() => {
      root?.render(
        <QueryClientProvider client={client}>
          <MemorySettings />
        </QueryClientProvider>
      );
    });
    await waitForUi(() => {
      if (container?.querySelector('textarea[aria-label="seed.md"]') === null) {
        throw new Error("The initial Memory note did not open.");
      }
    });

    const deleteButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Delete file"]'
    );
    if (deleteButton === null) {
      throw new Error("The Delete file button did not render.");
    }
    act(() => {
      deleteButton.click();
    });

    await waitForUi(() => {
      if (mocks.deleteFileMock.mock.calls.length !== 1) {
        throw new Error("The delete mutation did not run once.");
      }
      if (
        container?.querySelector('textarea[aria-label="notes.md"]') === null
      ) {
        throw new Error("The next remaining Memory note did not open.");
      }
      if (container?.textContent?.includes("seed.md") === true) {
        throw new Error("The deleted Memory note stayed in the list.");
      }
    });
    await settleUi();

    expect({
      deleteCall: mocks.deleteFileMock.mock.calls[0]?.[0],
      hasSeedOnServer: pendingServerFiles.has("seed.md"),
      readSeedAfterDelete: readsAfterDelete.includes("seed.md"),
      readNextNote: readsAfterDelete.includes("notes.md"),
      queryErrors,
      toastErrorCalls: mocks.toastErrorMock.mock.calls.length,
    }).toStrictEqual({
      deleteCall: { scope: "operator", path: "seed.md" },
      hasSeedOnServer: false,
      readSeedAfterDelete: false,
      readNextNote: true,
      queryErrors: [],
      toastErrorCalls: 0,
    });
  });
});
