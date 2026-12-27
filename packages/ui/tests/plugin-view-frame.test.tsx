// @vitest-environment happy-dom
import { JSON_RPC_ERROR_CODES } from "@workspace/shared/plugin";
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

  test("mediates ui/download-file safely while keeping sandbox strict", async () => {
    vi.spyOn(link, "call").mockImplementation((path) => {
      const procedure = path.at(-1);
      if (procedure === "createRenderTicket") {
        return Promise.resolve({
          ticket: "t-dl",
          renderUrl: "/api/plugin-sandbox/render/t-dl",
          trust: "untrusted-content",
          entry: "ui://aify-artifacts/preview",
          expiresAt: Date.now() + 60_000,
        });
      }
      return Promise.resolve({});
    });

    const originalUserActivation = Object.getOwnPropertyDescriptor(
      navigator,
      "userActivation"
    );
    const createObjectUrlSpy = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:test-download");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    const validDownload = {
      filename: "app.html",
      mediaType: "text/html; charset=utf-8",
      encoding: "utf-8",
      content: "<h1>hi</h1>",
    };

    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <PluginViewFrame
            canonicalId="@aify/artifacts"
            displayMode="panel"
            entry="ui://aify-artifacts/workbench"
            sessionId="sess-dl"
            title="Workbench"
            trust="untrusted-content"
            viewId="workbench"
            viewKey="@aify/artifacts:workbench"
          />
        );
        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      });

      const iframe = container.querySelector("iframe");
      expect(iframe?.getAttribute("sandbox")).toBe("allow-scripts");
      const postMessageSpy = vi.fn<() => void>();
      Object.defineProperty(iframe, "contentWindow", {
        configurable: true,
        value: { postMessage: postMessageSpy },
      });

      Object.defineProperty(navigator, "userActivation", {
        configurable: true,
        value: { isActive: false },
      });
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            source: iframe!.contentWindow,
            data: {
              jsonrpc: "2.0",
              id: 10,
              method: "ui/download-file",
              params: validDownload,
            },
          })
        );
        await new Promise((resolve) => {
          setTimeout(resolve, 10);
        });
      });

      const deniedMsg = (
        postMessageSpy.mock.calls.at(-1) as unknown[]
      )?.[0] as {
        error?: { code?: number };
      };
      expect(deniedMsg?.error?.code).toBe(
        JSON_RPC_ERROR_CODES.PERMISSION_DENIED
      );

      Object.defineProperty(navigator, "userActivation", {
        configurable: true,
        value: { isActive: true },
      });
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            source: iframe!.contentWindow,
            data: {
              jsonrpc: "2.0",
              id: 11,
              method: "ui/download-file",
              params: validDownload,
            },
          })
        );
        await new Promise((resolve) => {
          setTimeout(resolve, 10);
        });
      });

      const okMsg = (postMessageSpy.mock.calls.at(-1) as unknown[])?.[0] as {
        result?: { ok?: boolean };
      };
      expect({
        ok: okMsg?.result?.ok,
        createdUrl: createObjectUrlSpy.mock.calls.length,
        clicked: clickSpy.mock.calls.length,
      }).toStrictEqual({
        ok: true,
        createdUrl: 1,
        clicked: 1,
      });

      const invalidDownloads: {
        name: string;
        params: Record<string, unknown>;
      }[] = [
        {
          name: "parent traversal",
          params: { ...validDownload, filename: "../escape.html" },
        },
        {
          name: "bare parent traversal",
          params: { ...validDownload, filename: "a..b.html" },
        },
        {
          name: "path separator",
          params: { ...validDownload, filename: "dir/app.html" },
        },
        {
          name: "backslash separator",
          params: { ...validDownload, filename: "dir\\app.html" },
        },
        {
          name: "control character",
          params: { ...validDownload, filename: "app\u0000.html" },
        },
        {
          name: "long filename",
          params: { ...validDownload, filename: "x".repeat(121) },
        },
        {
          name: "media type",
          params: { ...validDownload, mediaType: "application/x-msdownload" },
        },
        {
          name: "encoding",
          params: { ...validDownload, encoding: "latin1" },
        },
        {
          name: "content length",
          params: {
            ...validDownload,
            content: "x".repeat(16 * 1024 * 1024 + 1),
          },
        },
        { name: "missing fields", params: {} },
      ];
      for (const [offset, invalid] of invalidDownloads.entries()) {
        const id = 20 + offset;
        await act(async () => {
          window.dispatchEvent(
            new MessageEvent("message", {
              source: iframe!.contentWindow,
              data: {
                jsonrpc: "2.0",
                id,
                method: "ui/download-file",
                params: invalid.params,
              },
            })
          );
          await new Promise((resolve) => {
            setTimeout(resolve, 0);
          });
        });
        const invalidMsg = (
          postMessageSpy.mock.calls.at(-1) as unknown[] | undefined
        )?.[0] as { id?: number; error?: { code?: number } } | undefined;
        expect({
          name: invalid.name,
          id: invalidMsg?.id,
          code: invalidMsg?.error?.code,
        }).toStrictEqual({
          name: invalid.name,
          id,
          code: JSON_RPC_ERROR_CODES.INVALID_PARAMS,
        });
      }
      expect({
        createdUrl: createObjectUrlSpy.mock.calls.length,
        clicked: clickSpy.mock.calls.length,
      }).toStrictEqual({
        createdUrl: 1,
        clicked: 1,
      });
    } finally {
      if (originalUserActivation) {
        Object.defineProperty(
          navigator,
          "userActivation",
          originalUserActivation
        );
      }
      await act(() => {
        root.unmount();
        return Promise.resolve();
      });
    }
  });

  test("reports one mount state across re-renders with a new callback identity", async () => {
    vi.spyOn(link, "call").mockImplementation((path) => {
      if (path.at(-1) === "createRenderTicket") {
        return Promise.resolve({
          ticket: "t-mount",
          renderUrl: "/api/plugin-sandbox/render/t-mount",
          trust: "untrusted-content",
          entry: "ui://aify-artifacts/preview",
          expiresAt: Date.now() + 60_000,
        });
      }
      return Promise.resolve({});
    });

    const onMountState = vi.fn<(active: boolean) => void>();
    const root = createRoot(container);
    const renderFrame = (title: string) =>
      root.render(
        <PluginViewFrame
          canonicalId="@aify/artifacts"
          displayMode="inline"
          entry="ui://aify-artifacts/preview"
          onMountState={(active) => onMountState(active)}
          title={title}
          trust="untrusted-content"
          viewId="artifact-preview"
          viewKey="@aify/artifacts:artifact-preview:snap-mount"
        />
      );
    try {
      await act(async () => {
        renderFrame("First");
        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      });
      expect(onMountState.mock.calls).toStrictEqual([[true]]);

      await act(async () => {
        renderFrame("Second");
        await new Promise((resolve) => {
          setTimeout(resolve, 0);
        });
      });
      expect(onMountState.mock.calls).toStrictEqual([[true]]);
    } finally {
      await act(() => {
        root.unmount();
        return Promise.resolve();
      });
    }
    expect(onMountState.mock.calls).toStrictEqual([[true], [false]]);
  });
});
