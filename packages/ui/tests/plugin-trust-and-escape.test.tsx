// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WORKSPACE_TRUST_NOTICE_MESSAGE_TYPE } from "@workspace/shared/ws-protocol";
import type * as ToastModule from "@workspace/ui/components/toast";
import type * as OrpcModule from "@workspace/ui/lib/transport/orpc";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  extractPluginHookGuardFailure,
  PluginGuardEscapeBanner,
} from "../src/blocks/capabilities/plugins/plugin-guard-escape-banner";
import type { WorkspaceTrustStatus } from "../src/blocks/capabilities/plugins/plugin-queries";
import {
  subscribeWorkspaceTrustNotices,
  WorkspaceTrustBanner,
  WorkspaceTrustDialog,
} from "../src/blocks/capabilities/plugins/workspace-trust-dialog";
import { extractPendingApprovals } from "../src/blocks/transcript/assistant-entries";
import { AssistantMessage } from "../src/blocks/transcript/assistant-message";
import { useChannelStore } from "../src/stores/channel";
import "../src/i18n";

const mocks = vi.hoisted(() => ({
  listPluginsMock: vi.fn<() => Promise<unknown>>(),
  rollbackMock: vi.fn<(input: unknown) => Promise<unknown>>(),
  setComponentEnabledMock: vi.fn<(input: unknown) => Promise<unknown>>(),
  updateSettingsMock: vi.fn<(input: unknown) => Promise<unknown>>(),
  approveTrustMock: vi.fn<(input: unknown) => Promise<unknown>>(),
  setSafeModeMock: vi.fn<(input: unknown) => Promise<unknown>>(),
  revokeTrustMock: vi.fn<(input: unknown) => Promise<unknown>>(),
  toastMock: vi.fn<(options: unknown) => void>(),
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
        plugin: {
          list: mocks.listPluginsMock,
          rollback: mocks.rollbackMock,
          setComponentEnabled: mocks.setComponentEnabledMock,
        },
        project: {
          approveTrust: mocks.approveTrustMock,
          setSafeMode: mocks.setSafeModeMock,
          revokeTrust: mocks.revokeTrustMock,
        },
        setting: {
          update: mocks.updateSettingsMock,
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
  for (let attempt = 0; attempt < 80; attempt += 1) {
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

const staleTrust: WorkspaceTrustStatus = {
  projectId: "proj-1",
  primaryDir: "/tmp/repo",
  hasManifest: true,
  requiresTrust: true,
  state: "trusted",
  effectiveState: "stale-fingerprint",
  currentFingerprint: "dir-sha256:9999888877776666",
  approvedFingerprint: "dir-sha256:1111222233334444",
  summary: {
    externalItems: [
      {
        canonicalId: "@acme/github-suite",
        version: "^1.0.0",
        installed: false,
        globallyDisabled: false,
      },
    ],
    repoLocalPlugins: [
      {
        relativePath: "./.aify-zero/plugins/local-guard",
        canonicalId: "repo:./.aify-zero/plugins/local-guard",
        name: "local-guard",
        dirDigest: "dir-sha256:abcd1234",
      },
    ],
    customRegistries: [],
    configOverrides: [
      {
        canonicalId: "@acme/github-suite",
        key: "apiBaseUrl",
        isUrlField: true,
        ignoredSecret: false,
      },
    ],
    warnings: [],
  },
};

describe("Workspace Trust & Guard Escape Hatch", () => {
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

    mocks.listPluginsMock.mockResolvedValue({
      items: [
        {
          record: {
            installId: "inst-gh",
            canonicalId: "@acme/github-suite",
            installMode: "managed-copy",
            previousRevision: "rev-prev",
          },
        },
      ],
    });
    mocks.rollbackMock.mockResolvedValue({});
    mocks.setComponentEnabledMock.mockResolvedValue({});
    mocks.updateSettingsMock.mockResolvedValue({ pluginHooksEnabled: false });
    mocks.approveTrustMock.mockResolvedValue({});
    mocks.setSafeModeMock.mockResolvedValue({});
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

  test("extracts structured PluginHookGuardFailure from tool output-denied extensions", () => {
    expect(extractPluginHookGuardFailure(undefined)).toBeNull();
    expect(extractPluginHookGuardFailure({ other: {} })).toBeNull();
    expect(
      extractPluginHookGuardFailure({
        "plugin-hook": {
          kind: "guard-hook-error",
          canonicalId: "@acme/github-suite",
          pluginName: "github-suite",
          hookKey: "hook:guard",
          hookId: "guard",
          stderrExcerpt: "boom",
          reason: "exited 1",
          actions: ["rollback", "disable-hook", "disable-all-hooks"],
        },
      })
    ).toMatchObject({
      canonicalId: "@acme/github-suite",
      hookId: "guard",
      stderrExcerpt: "boom",
    });
  });

  test("triggers rollback, disable guard hook, and disable all Plugin Hooks from escape banner", async () => {
    act(() => {
      root?.render(
        <QueryClientProvider client={queryClient!}>
          <PluginGuardEscapeBanner
            failure={{
              kind: "guard-hook-error",
              canonicalId: "@acme/github-suite",
              pluginName: "github-suite",
              hookKey: "hook:guard",
              hookId: "guard",
              stderrExcerpt: "policy parse error",
              reason: "Fail-closed guard hook failed.",
              actions: ["rollback", "disable-hook", "disable-all-hooks"],
            }}
          />
        </QueryClientProvider>
      );
    });

    await waitForUi(() => {
      if (!container?.textContent?.includes("Rollback plugin")) {
        throw new Error("Rollback escape button did not appear.");
      }
    });

    const buttons = [...(container?.querySelectorAll("button") ?? [])];
    act(() => {
      buttons.find((b) => b.textContent?.includes("Rollback plugin"))?.click();
    });
    await waitForUi(() => {
      expect(mocks.rollbackMock).toHaveBeenCalledWith({
        installId: "inst-gh",
        includeCoordinatedDependencies: true,
      });
    });

    act(() => {
      buttons
        .find((b) => b.textContent?.includes("Disable guard hook"))
        ?.click();
    });
    await waitForUi(() => {
      expect(mocks.setComponentEnabledMock).toHaveBeenCalledWith({
        installId: "inst-gh",
        componentKey: "hook:guard",
        enabled: false,
        confirmGuardHook: true,
      });
    });

    act(() => {
      buttons
        .find((b) => b.textContent?.includes("Disable all Plugin Hooks"))
        ?.click();
    });
    await waitForUi(() => {
      expect(mocks.updateSettingsMock).toHaveBeenCalledWith({
        pluginHooksEnabled: false,
      });
    });
  });

  test("shows the guard escape banner for a guard-denied call in the collapsed Session stream", async () => {
    const failure = {
      kind: "guard-hook-error",
      canonicalId: "@acme/github-suite",
      pluginName: "github-suite",
      hookKey: "hook:guard",
      hookId: "guard",
      stderrExcerpt: "policy parse error",
      reason: "Fail-closed guard hook failed.",
      actions: ["rollback", "disable-hook", "disable-all-hooks"],
    };
    const deniedPart = {
      type: "tool-bash",
      toolCallId: "call-1",
      toolName: "bash",
      state: "output-denied",
      input: { command: "rm -rf /" },
      errorText: "Guard hook failed",
      extensions: { "plugin-hook": failure },
    };
    const turn = {
      type: "assistant",
      id: "turn-1",
      createdAt: 0,
      status: "wait_review",
      content: [{ type: "assistant", id: "step-1", content: [deniedPart] }],
    };
    // The pending-approval extractor includes the denied part.
    expect(
      extractPendingApprovals(
        turn.content as unknown as Parameters<typeof extractPendingApprovals>[0]
      )
    ).toHaveLength(1);

    act(() => {
      root?.render(
        <QueryClientProvider client={queryClient!}>
          <AssistantMessage
            bot={{ id: "default", name: "Aify" } as never}
            onOpenDeliverable={vi.fn<() => void>()}
            onRespondToolApproval={vi.fn<() => void>()}
            sessionId="sess-1"
            turn={turn as never}
          />
        </QueryClientProvider>
      );
    });

    await waitForUi(() => {
      if (
        !container?.textContent?.includes("Guard hook blocked tool execution")
      ) {
        throw new Error(
          "Collapsed stream did not render the guard escape banner."
        );
      }
    });
    await waitForUi(() => {
      if (!container?.textContent?.includes("Disable guard hook")) {
        throw new Error(
          "Collapsed stream did not render the guard hook action."
        );
      }
    });
    expect(container?.textContent).toContain("Rollback plugin");
    expect(container?.textContent).toContain("Disable all Plugin Hooks");
  });

  test("renders Workspace Trust banner and approves trust with URL highlight", async () => {
    const onReview = vi.fn<() => void>();
    act(() => {
      root?.render(
        <QueryClientProvider client={queryClient!}>
          <WorkspaceTrustBanner
            onReview={onReview}
            projectName="aify-zero"
            trust={staleTrust}
          />
          <WorkspaceTrustDialog
            onOpenChange={vi.fn<() => void>()}
            open
            projectName="aify-zero"
            trust={staleTrust}
          />
        </QueryClientProvider>
      );
    });

    await waitForUi(() => {
      if (!document.body.textContent?.includes("URL field")) {
        throw new Error("Workspace Trust dialog did not render URL highlight.");
      }
    });

    const approveBtn = [...document.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Trust workspace")
    );
    act(() => {
      approveBtn?.click();
    });

    await waitForUi(() => {
      expect(mocks.approveTrustMock).toHaveBeenCalledWith({
        projectId: "proj-1",
        installMissingExternal: true,
      });
    });
  });

  test("subscribes to workspace.trust.notice channel broadcasts, shows warning toast, and invalidates queries", () => {
    const invalidateSpy = vi.spyOn(queryClient!, "invalidateQueries");
    let listener:
      | ((message: { type: string; data?: unknown }) => void)
      | undefined;
    const listenSpy = vi
      .spyOn(useChannelStore.getState(), "listen")
      .mockImplementation((fn) => {
        listener = fn;
        return () => {
          listener = undefined;
        };
      });

    const unsubscribe = subscribeWorkspaceTrustNotices(queryClient!);
    listener?.({
      type: WORKSPACE_TRUST_NOTICE_MESSAGE_TYPE,
      data: {
        projectId: "proj-1",
        message: "Safe mode applied for untrusted workspace.",
      },
    });

    expect(mocks.toastMock).toHaveBeenCalledWith({
      description: "Safe mode applied for untrusted workspace.",
      type: "warning",
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["project-trust"],
    });

    unsubscribe();
    listenSpy.mockRestore();
  });
});
