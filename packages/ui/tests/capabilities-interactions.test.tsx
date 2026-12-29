// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type * as ToastModule from "@workspace/ui/components/toast";
import type * as OrpcModule from "@workspace/ui/lib/transport/orpc";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { CapabilityAssignmentBot } from "../src/blocks/capabilities/bot-assignment";
import {
  BotAssignmentChecklist,
  useCapabilityBotToggle,
} from "../src/blocks/capabilities/bot-assignment-popover";
import { CapabilitiesSkillsSection } from "../src/blocks/capabilities/capabilities-skills-section";
import { McpServerManager } from "../src/blocks/mcp/mcp-server-manager";
import type { McpServerRow } from "../src/blocks/mcp/mcp-server-manager";
import { invalidateBots } from "../src/lib/bots-changed";
import "../src/i18n";

const mocks = vi.hoisted(() => ({
  listCapabilityAssignmentsMock: vi.fn<() => Promise<unknown>>(),
  listGlobalSkillsMock: vi.fn<() => Promise<unknown>>(),
  setGlobalEnabledMock:
    vi.fn<(input: { name: string; enabled: boolean }) => Promise<unknown>>(),
  toastMock: vi.fn<(options: unknown) => void>(),
  updateBotMock: vi.fn<() => Promise<unknown>>(),
}));

vi.mock(
  import("@workspace/ui/components/toast"),
  () =>
    ({
      toast: mocks.toastMock,
    }) as unknown as typeof ToastModule
);

vi.mock(
  import("@workspace/ui/lib/transport/orpc"),
  () =>
    ({
      client: {
        bot: {
          listCapabilityAssignments: mocks.listCapabilityAssignmentsMock,
          update: mocks.updateBotMock,
        },
        skill: {
          listGlobal: mocks.listGlobalSkillsMock,
          setGlobalEnabled: mocks.setGlobalEnabledMock,
        },
      },
    }) as unknown as typeof OrpcModule
);

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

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

const docsServer: McpServerRow = {
  id: "global-docs",
  name: "docs",
  enabled: true,
  autoApprove: false,
  transport: {
    type: "http",
    url: "https://docs.example.com/mcp",
    headers: {},
  },
};

const fsServer: McpServerRow = {
  id: "global-fs",
  name: "files",
  enabled: true,
  autoApprove: false,
  transport: { type: "stdio", command: "npx", args: ["fs-mcp"], env: {} },
};

const sampleBot: CapabilityAssignmentBot = {
  id: "bot-1",
  name: "Helper Bot",
  avatarPath: null,
  skills: { globalMode: "all", globalNames: [] },
  mcp: { globalMode: "all", globalServerIds: [] },
};

function BotToggleHarness({
  save,
}: {
  readonly save: (
    targetId: string,
    bot: CapabilityAssignmentBot,
    checked: boolean
  ) => Promise<{ modeChangedFromAll: boolean }>;
}) {
  const { busyBotIds, toggle } = useCapabilityBotToggle({
    botQueryKey: "bot-mcp-status",
    save,
  });

  return (
    <BotAssignmentChecklist
      bots={[sampleBot]}
      busyBotIds={busyBotIds}
      isAllMode={(bot) => bot.mcp.globalMode === "all"}
      isUsing={() => true}
      onToggle={(bot, checked) => {
        void toggle("global-docs", bot, checked);
      }}
    />
  );
}

describe("Capabilities interactive flows", () => {
  let container: HTMLDivElement | undefined;
  let root: ReturnType<typeof createRoot> | undefined;
  let queryClient: QueryClient | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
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

  test("preserves hidden MCP servers when toggling and deleting under an active searchQuery", async () => {
    const onSaveServers = vi.fn<(servers: McpServerRow[]) => Promise<void>>(
      async () => {
        await Promise.resolve();
      }
    );
    const client = queryClient;
    if (!client || !root) {
      throw new Error("Test harness was not initialized.");
    }

    act(() => {
      root?.render(
        <QueryClientProvider client={client}>
          <McpServerManager
            onAuthorize={async () => {
              await Promise.resolve();
            }}
            onRevoke={async () => {
              await Promise.resolve();
            }}
            onSaveServers={onSaveServers}
            onTestServer={async () => {
              await Promise.resolve();
              return { ok: true, toolCount: 0 };
            }}
            searchQuery="docs"
            servers={[docsServer, fsServer]}
            statuses={[]}
            title="MCP Servers"
          />
        </QueryClientProvider>
      );
    });

    await waitForUi(() => {
      if (container?.querySelector('[aria-label="Enabled docs"]') === null) {
        throw new Error("Filtered docs server switch did not render.");
      }
    });

    const toggleSwitch = container?.querySelector<HTMLElement>(
      '[aria-label="Enabled docs"]'
    );
    act(() => {
      toggleSwitch?.click();
    });
    await waitForUi(() => {
      if (onSaveServers.mock.calls.length !== 1) {
        throw new Error("Expected toggle to invoke onSaveServers.");
      }
    });

    const deleteTrigger = container?.querySelector<HTMLButtonElement>(
      'button[aria-label="Delete docs"]'
    );
    act(() => {
      deleteTrigger?.click();
    });
    await waitForUi(() => {
      const confirmButton = [...document.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "Delete"
      );
      if (!confirmButton) {
        throw new Error("Delete confirmation button did not render.");
      }
    });
    const confirmButton = [...document.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Delete"
    );
    act(() => {
      confirmButton?.click();
    });
    await waitForUi(() => {
      if (onSaveServers.mock.calls.length !== 2) {
        throw new Error("Expected delete to invoke onSaveServers.");
      }
    });

    expect(onSaveServers.mock.calls[0]?.[0]).toStrictEqual([
      { ...docsServer, enabled: false },
      fsServer,
    ]);
    expect(onSaveServers.mock.calls[1]?.[0]).toStrictEqual([fsServer]);
  });

  test("invalidates listSessionResources when toggling a global Skill", async () => {
    const client = queryClient;
    if (!client || !root) {
      throw new Error("Test harness was not initialized.");
    }
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");

    mocks.listGlobalSkillsMock.mockResolvedValue({
      skills: [
        {
          name: "alpha",
          description: "Alpha helper.",
          content: "# Alpha",
          location: "/home/user/.aify-studio/skills/alpha/SKILL.md",
          dirPath: "/home/user/.aify-studio/skills/alpha",
          origin: { kind: "host", dir: ".aify-studio" },
          enabled: true,
          toggleable: true,
        },
      ],
      roots: [],
      diagnostics: [],
    });
    mocks.listCapabilityAssignmentsMock.mockResolvedValue({
      bots: [sampleBot],
    });
    mocks.setGlobalEnabledMock.mockResolvedValue({
      name: "alpha",
      enabled: false,
      disabledGlobalSkills: ["alpha"],
    });

    act(() => {
      root?.render(
        <QueryClientProvider client={client}>
          <CapabilitiesSkillsSection />
        </QueryClientProvider>
      );
    });

    await waitForUi(() => {
      if (
        container?.querySelector('[aria-label="Enable skill alpha"]') === null
      ) {
        throw new Error("Global skill switch did not render.");
      }
    });

    const toggleSwitch = container?.querySelector<HTMLElement>(
      '[aria-label="Enable skill alpha"]'
    );
    act(() => {
      toggleSwitch?.click();
    });

    await waitForUi(() => {
      if (mocks.setGlobalEnabledMock.mock.calls.length !== 1) {
        throw new Error("Expected setGlobalEnabled to be called once.");
      }
    });
    await settleUi();

    const invalidatedKeys = invalidateSpy.mock.calls.map(
      (call) => call[0]?.queryKey
    );
    expect(mocks.setGlobalEnabledMock).toHaveBeenCalledWith({
      name: "alpha",
      enabled: false,
    });
    expect(invalidatedKeys).toStrictEqual(
      expect.arrayContaining([
        ["capabilities-skills"],
        ["settings"],
        ["bot-skills"],
        ["listSessionResources"],
      ])
    );
  });

  test("disables in-flight Bot checkboxes, refreshes session/Bot caches, and surfaces toasts", async () => {
    const client = queryClient;
    if (!client || !root) {
      throw new Error("Test harness was not initialized.");
    }
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");
    let resolveFirst:
      | ((value: { modeChangedFromAll: boolean }) => void)
      | undefined;
    const save = vi
      .fn<
        (
          targetId: string,
          bot: CapabilityAssignmentBot,
          checked: boolean
        ) => Promise<{ modeChangedFromAll: boolean }>
      >()
      .mockImplementationOnce(
        async () =>
          await new Promise<{ modeChangedFromAll: boolean }>((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockRejectedValueOnce(new Error("Duplicate MCP name"));

    act(() => {
      root?.render(
        <QueryClientProvider client={client}>
          <BotToggleHarness save={save} />
        </QueryClientProvider>
      );
    });

    await waitForUi(() => {
      if (container?.querySelector('[aria-label="Helper Bot"]') === null) {
        throw new Error("Bot checkbox did not render.");
      }
    });

    const checkbox = () =>
      container?.querySelector<HTMLElement>('[aria-label="Helper Bot"]');
    act(() => {
      checkbox()?.click();
    });
    await settleUi();

    expect(
      checkbox()?.dataset.disabled !== undefined ||
        checkbox()?.getAttribute("aria-disabled") === "true" ||
        (checkbox() as HTMLButtonElement | null)?.disabled === true
    ).toBeTruthy();

    await act(async () => {
      resolveFirst?.({ modeChangedFromAll: true });
      await Promise.resolve();
    });
    await settleUi();

    const invalidatedKeys = invalidateSpy.mock.calls.map(
      (call) => call[0]?.queryKey
    );
    expect(invalidatedKeys).toStrictEqual(
      expect.arrayContaining([
        ["capability-assignments"],
        ["list_bots"],
        ["bot", "bot-1"],
        ["bot-mcp-status", "bot-1"],
        ["listSessionResources"],
      ])
    );
    expect(invalidatedKeys).not.toStrictEqual(
      expect.arrayContaining([["bots"]])
    );
    expect(mocks.toastMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: "info" })
    );

    act(() => {
      checkbox()?.click();
    });
    await waitForUi(() => {
      if (mocks.toastMock.mock.calls.length < 2) {
        throw new Error("Expected error toast after rejected toggle.");
      }
    });
    expect(mocks.toastMock).toHaveBeenLastCalledWith({
      description: "Duplicate MCP name",
      type: "error",
    });
  });

  test("invalidateBots refreshes capability-assignments alongside Bot queries", () => {
    const client = queryClient;
    if (!client) {
      throw new Error("Test harness was not initialized.");
    }
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");

    invalidateBots(client, { action: "updated", botId: "bot-1" });

    const invalidatedKeys = invalidateSpy.mock.calls.map(
      (call) => call[0]?.queryKey
    );
    expect(invalidatedKeys).toStrictEqual([
      ["list_bots"],
      ["bot-delegation-candidates"],
      ["capability-assignments"],
      ["bot", "bot-1"],
    ]);
  });
});
