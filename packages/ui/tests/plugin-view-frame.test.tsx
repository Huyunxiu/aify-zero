// @vitest-environment happy-dom
import { link } from "@workspace/ui/lib/orpc";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { PluginViewFrame } from "../src/blocks/plugin-view/plugin-view-frame";
import "../src/i18n";

describe("PluginViewFrame SEP-1865 bridge", () => {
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

  test("forwards bindingId to callViewTool and pushes ui/notifications/tool-result once after ui/initialize", async () => {
    const rpcCalls: { path: readonly string[]; input: unknown }[] = [];
    vi.spyOn(link, "call").mockImplementation((path, input) => {
      rpcCalls.push({ path, input });
      const procedure = path.at(-1);
      if (procedure === "createRenderTicket") {
        return Promise.resolve({
          ticket: "t-1",
          renderUrl: "/api/plugin-sandbox/render/t-1",
          trust: "untrusted-content",
          entry: "ui://aify-artifacts/preview",
          expiresAt: Date.now() + 60_000,
        });
      }
      if (procedure === "getToolSnapshot") {
        return Promise.resolve({
          snapshotId: "snap-1",
          sessionId: "sess-1",
          canonicalId: "@aify/artifacts",
          viewId: "artifact-preview",
          serverKey: "main",
          toolName: "present_artifact",
          input: { key: "tracker", title: "Tracker" },
          result: {
            content: [{ type: "text", text: "ok" }],
            structuredContent: { artifactKey: "tracker", revision: 2 },
          },
          bytes: 128,
          createdAt: Date.now(),
        });
      }
      if (procedure === "callViewTool") {
        return Promise.resolve({
          content: [{ type: "text", text: "ok" }],
          structuredContent: { ok: true },
        });
      }
      return Promise.resolve({});
    });

    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <PluginViewFrame
            bindingId="cap-1:bind-1"
            canonicalId="@aify/artifacts"
            displayMode="inline"
            entry="ui://aify-artifacts/preview"
            serverKey="main"
            sessionId="sess-1"
            snapshotId="snap-1"
            title="Tracker"
            trust="untrusted-content"
            viewId="artifact-preview"
            viewKey="@aify/artifacts:artifact-preview:snap-1"
          />
        );
        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      });

      const iframe = container.querySelector("iframe");
      expect(iframe).not.toBeNull();
      const postMessageSpy = vi.fn<() => void>();
      Object.defineProperty(iframe, "contentWindow", {
        configurable: true,
        value: { postMessage: postMessageSpy },
      });

      await act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            source: iframe!.contentWindow,
            data: {
              jsonrpc: "2.0",
              id: 1,
              method: "ui/initialize",
              params: { protocolVersion: "2026-01-26" },
            },
          })
        );
        window.dispatchEvent(
          new MessageEvent("message", {
            source: iframe!.contentWindow,
            data: {
              jsonrpc: "2.0",
              method: "ui/notifications/initialized",
              params: {},
            },
          })
        );
        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      });

      const snapshotCalls = rpcCalls.filter(
        (c) => c.path.at(-1) === "getToolSnapshot"
      );
      expect({
        snapshotCalls: snapshotCalls.length,
        pushedToolResult: postMessageSpy.mock.calls.some((call) => {
          const payload = (call as unknown[])[0] as
            | { method?: string }
            | undefined;
          return payload?.method === "ui/notifications/tool-result";
        }),
      }).toStrictEqual({
        snapshotCalls: 1,
        pushedToolResult: true,
      });

      await act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            source: iframe!.contentWindow,
            data: {
              jsonrpc: "2.0",
              id: 2,
              method: "tools/call",
              params: {
                name: "artifact_get",
                arguments: { key: "tracker" },
              },
            },
          })
        );
        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      });

      const callToolReq = rpcCalls.find(
        (c) => c.path.at(-1) === "callViewTool"
      );
      expect(callToolReq?.input).toMatchObject({
        sessionId: "sess-1",
        canonicalId: "@aify/artifacts",
        viewId: "artifact-preview",
        bindingId: "cap-1:bind-1",
        serverKey: "main",
        toolName: "artifact_get",
        input: { key: "tracker" },
      });
    } finally {
      await act(() => {
        root.unmount();
        return Promise.resolve();
      });
    }
  });
});
