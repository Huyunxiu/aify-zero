// @vitest-environment happy-dom
import type { PluginViewUiRef } from "@workspace/shared/plugin";
import { link } from "@workspace/ui/lib/transport/orpc";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { InlinePluginView } from "../src/blocks/plugin-view/inline-plugin-view";
import { InlineViewBudgetProvider } from "../src/blocks/plugin-view/inline-view-budget";
import { PluginViewTurnProvider } from "../src/blocks/plugin-view/plugin-view-context";
import "../src/i18n";

const HANDLE = "v-1234abcd";
const FENCE_CODE = HANDLE;
const uiRef: PluginViewUiRef = {
  snapshotId: "snap-inline",
  viewHandle: HANDLE,
  canonicalId: "@aify/artifacts",
  viewId: "artifact-preview",
  title: "Artifact",
  entry: "ui://aify-artifacts/preview",
  resourceUri: "ui://aify-artifacts/preview",
  trust: "untrusted-content",
  serverKey: "main",
  serverName: "artifacts-main",
  toolName: "present_artifact",
  allowedTools: ["artifact_get", "artifact_export"],
};

describe("InlinePluginView hooks", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
  });

  afterEach(() => {
    container.remove();
    vi.restoreAllMocks();
  });

  test("renders a resolved handle after an incomplete fence without changing hook order", async () => {
    vi.spyOn(link, "call").mockResolvedValue({
      ticket: "t-inline",
      renderUrl: "/api/plugin-sandbox/render/t-inline",
      trust: "untrusted-content",
      entry: "ui://aify-artifacts/preview",
      expiresAt: Date.now() + 6e4,
    });
    const emptyContext = {
      sessionId: "sess-inline",
      viewsByHandle: new Map<string, PluginViewUiRef>(),
      rawTextByHandle: new Map<string, string>(),
      inlineHandles: new Set<string>(),
    };
    const resolvedContext = {
      ...emptyContext,
      viewsByHandle: new Map([[HANDLE, uiRef]]),
      inlineHandles: new Set([HANDLE]),
    };
    const root = createRoot(container);
    const render = (
      incomplete: boolean,
      value: typeof emptyContext | typeof resolvedContext
    ) =>
      root.render(
        <InlineViewBudgetProvider>
          <PluginViewTurnProvider value={value}>
            <InlinePluginView code={FENCE_CODE} incomplete={incomplete} />
          </PluginViewTurnProvider>
        </InlineViewBudgetProvider>
      );
    try {
      await act(async () => {
        render(true, resolvedContext);
        await Promise.resolve();
      });
      expect(
        container.querySelector('[data-part="inline-view-skeleton"]')
      ).not.toBeNull();

      await act(async () => {
        render(false, emptyContext);
        await Promise.resolve();
      });
      expect(
        container.querySelector('[data-part="inline-view-fallback"]')
      ).not.toBeNull();

      await act(async () => {
        render(false, resolvedContext);
        await new Promise((resolve) => {
          setTimeout(resolve, 10);
        });
      });
      expect(
        container.querySelector('[data-part="inline-view"]')
      ).not.toBeNull();
    } finally {
      await act(() => {
        root.unmount();
        return Promise.resolve();
      });
    }
  });
});
