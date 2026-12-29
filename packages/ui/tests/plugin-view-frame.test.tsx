// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { JSON_RPC_ERROR_CODES } from "@workspace/shared/plugin";
import { link } from "@workspace/ui/lib/transport/orpc";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  clearPluginAiConsentGrants,
  PluginViewFrame,
} from "../src/blocks/plugin-view/plugin-view-frame";
import { PluginFileViewerHost } from "../src/blocks/preview/file-viewer-open-with";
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
    clearPluginAiConsentGrants();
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

  test("gates ui/update-model-context on hasBeenActive and throttles rapid updates", async () => {
    const contextUpdates: unknown[] = [];
    vi.spyOn(link, "call").mockImplementation((path, input) => {
      const procedure = path.at(-1);
      if (procedure === "createRenderTicket") {
        return Promise.resolve({
          ticket: "t-ctx",
          renderUrl: "/api/plugin-sandbox/render/t-ctx",
          trust: "untrusted-content",
          entry: "ui://aify-artifacts/preview",
          expiresAt: Date.now() + 60_000,
        });
      }
      if (procedure === "updateModelContext") {
        contextUpdates.push(input);
        return Promise.resolve({ updated: true });
      }
      return Promise.resolve({});
    });

    const originalUserActivation = Object.getOwnPropertyDescriptor(
      navigator,
      "userActivation"
    );
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <PluginViewFrame
            canonicalId="@aify/artifacts"
            displayMode="panel"
            entry="ui://aify-artifacts/workbench"
            sessionId="sess-ctx"
            title="Slides"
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
      const postMessageSpy = vi.fn<() => void>();
      Object.defineProperty(iframe, "contentWindow", {
        configurable: true,
        value: { postMessage: postMessageSpy },
      });

      Object.defineProperty(navigator, "userActivation", {
        configurable: true,
        value: { isActive: false, hasBeenActive: false },
      });
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            source: iframe!.contentWindow,
            data: {
              jsonrpc: "2.0",
              id: 1,
              method: "ui/update-model-context",
              params: { content: [{ type: "text", text: '{"slide":1}' }] },
            },
          })
        );
        await new Promise((resolve) => {
          setTimeout(resolve, 10);
        });
      });
      const denied = (postMessageSpy.mock.calls.at(-1) as unknown[])?.[0] as {
        error?: { code?: number };
      };

      Object.defineProperty(navigator, "userActivation", {
        configurable: true,
        value: { isActive: false, hasBeenActive: true },
      });
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            source: iframe!.contentWindow,
            data: {
              jsonrpc: "2.0",
              id: 2,
              method: "ui/update-model-context",
              params: { content: [{ type: "text", text: '{"slide":2}' }] },
            },
          })
        );
        window.dispatchEvent(
          new MessageEvent("message", {
            source: iframe!.contentWindow,
            data: {
              jsonrpc: "2.0",
              id: 3,
              method: "ui/update-model-context",
              params: { content: [{ type: "text", text: '{"slide":3}' }] },
            },
          })
        );
        await new Promise((resolve) => {
          setTimeout(resolve, 15);
        });
      });

      const accepted = (
        postMessageSpy.mock.calls.find(
          (c) => ((c as unknown[])[0] as { id?: number })?.id === 2
        ) as unknown[] | undefined
      )?.[0] as { result?: { updated?: boolean } } | undefined;
      const throttled = (
        postMessageSpy.mock.calls.find(
          (c) => ((c as unknown[])[0] as { id?: number })?.id === 3
        ) as unknown[] | undefined
      )?.[0] as
        | { result?: { updated?: boolean; throttled?: boolean } }
        | undefined;

      expect({
        deniedCode: denied?.error?.code,
        accepted: accepted?.result,
        throttled: throttled?.result,
        serverCalls: contextUpdates.length,
      }).toStrictEqual({
        deniedCode: JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
        accepted: { updated: true },
        throttled: { updated: false, throttled: true },
        serverCalls: 1,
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

  test("prompts trusted host consent dialog before ui/ai-complete and supports revoke", async () => {
    let aiCalls = 0;
    vi.spyOn(link, "call").mockImplementation((path) => {
      const procedure = path.at(-1);
      if (procedure === "createRenderTicket") {
        return Promise.resolve({
          ticket: "t-ai",
          renderUrl: "/api/plugin-sandbox/render/t-ai",
          trust: "untrusted-content",
          entry: "ui://aify-artifacts/preview",
          expiresAt: Date.now() + 60_000,
        });
      }
      if (procedure === "getAiInfo") {
        return Promise.resolve({
          model: "openai/gpt-5",
          quotas: {
            maxInputBytes: 16_384,
            maxOutputTokens: 2048,
            maxCallsPerMinute: 10,
            maxCallsPerScope: 50,
          },
          usedCalls: aiCalls,
        });
      }
      if (procedure === "completeAi") {
        aiCalls += 1;
        return Promise.resolve({
          text: `answer-${aiCalls}`,
          model: "openai/gpt-5",
          usage: {
            usedCalls: aiCalls,
            maxCalls: 50,
            remainingCalls: 50 - aiCalls,
            maxCallsPerMinute: 10,
            maxOutputTokens: 2048,
          },
        });
      }
      return Promise.resolve({});
    });

    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <PluginViewFrame
            canonicalId="@aify/artifacts"
            displayMode="panel"
            entry="ui://aify-artifacts/workbench"
            permissions={["clipboardWrite", "aiComplete"]}
            sessionId="sess-ai"
            title="Tutor"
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
      const postMessageSpy = vi.fn<() => void>();
      Object.defineProperty(iframe, "contentWindow", {
        configurable: true,
        value: { postMessage: postMessageSpy },
      });

      // Fire two concurrent calls before consent to verify single-dialog coalescing.
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            source: iframe!.contentWindow,
            data: {
              jsonrpc: "2.0",
              id: 41,
              method: "ui/ai-complete",
              params: { artifactKey: "tutor", prompt: "hello" },
            },
          })
        );
        window.dispatchEvent(
          new MessageEvent("message", {
            source: iframe!.contentWindow,
            data: {
              jsonrpc: "2.0",
              id: 42,
              method: "ui/ai-complete",
              params: { artifactKey: "tutor", prompt: "hello-2" },
            },
          })
        );
        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      });

      const dialog = document.body.querySelector(
        '[data-part="plugin-ai-consent-dialog"]'
      );
      expect(dialog).not.toBeNull();
      const allowBtn = [...(dialog?.querySelectorAll("button") ?? [])].find(
        (btn) => btn.textContent?.includes("Allow")
      );
      expect(allowBtn).toBeDefined();

      await act(async () => {
        allowBtn?.click();
        await new Promise((resolve) => {
          setTimeout(resolve, 35);
        });
      });

      const firstReply = (
        postMessageSpy.mock.calls.find(
          (c) => ((c as unknown[])[0] as { id?: number })?.id === 41
        ) as unknown[] | undefined
      )?.[0] as { result?: { text?: string } } | undefined;
      const secondReply = (
        postMessageSpy.mock.calls.find(
          (c) => ((c as unknown[])[0] as { id?: number })?.id === 42
        ) as unknown[] | undefined
      )?.[0] as { result?: { text?: string } } | undefined;
      const grantBar = container.querySelector(
        '[data-part="plugin-ai-grant-bar"]'
      );
      const revokeBtn = [...(grantBar?.querySelectorAll("button") ?? [])].find(
        (btn) => btn.textContent?.includes("Revoke")
      );

      await act(async () => {
        revokeBtn?.click();
        await new Promise((resolve) => {
          setTimeout(resolve, 15);
        });
      });
      const grantBarAfterRevoke = container.querySelector(
        '[data-part="plugin-ai-grant-bar"]'
      );

      // Next request after Revoke must re-prompt; denying it returns PERMISSION_DENIED.
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            source: iframe!.contentWindow,
            data: {
              jsonrpc: "2.0",
              id: 43,
              method: "ui/ai-complete",
              params: { artifactKey: "tutor", prompt: "after-revoke" },
            },
          })
        );
        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      });
      const rePromptDialog = document.body.querySelector(
        '[data-part="plugin-ai-consent-dialog"]'
      );
      const cancelBtn = [
        ...(rePromptDialog?.querySelectorAll("button") ?? []),
      ].find((btn) => btn.textContent?.includes("Cancel"));
      await act(async () => {
        cancelBtn?.click();
        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      });
      const deniedReply = (
        postMessageSpy.mock.calls.find(
          (c) => ((c as unknown[])[0] as { id?: number })?.id === 43
        ) as unknown[] | undefined
      )?.[0] as { error?: { code?: number } } | undefined;

      expect({
        firstText: firstReply?.result?.text,
        secondText: secondReply?.result?.text,
        hadGrantBar: grantBar !== null,
        clearedGrantBar: grantBarAfterRevoke === null,
        rePrompted: rePromptDialog !== null,
        deniedCode: deniedReply?.error?.code,
        aiCalls,
      }).toStrictEqual({
        firstText: "answer-1",
        secondText: "answer-2",
        hadGrantBar: true,
        clearedGrantBar: true,
        rePrompted: true,
        deniedCode: JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
        aiCalls: 2,
      });
    } finally {
      await act(() => {
        root.unmount();
        return Promise.resolve();
      });
    }
  });

  test("rejects ui/ai-complete when the view does not declare aiComplete permission", async () => {
    const rpcCalls: string[] = [];
    vi.spyOn(link, "call").mockImplementation((path) => {
      rpcCalls.push(path.at(-1) ?? "");
      if (path.at(-1) === "createRenderTicket") {
        return Promise.resolve({
          ticket: "t-no-ai",
          renderUrl: "/api/plugin-sandbox/render/t-no-ai",
          trust: "untrusted-content",
          entry: "ui://aify-artifacts/preview",
          expiresAt: Date.now() + 60_000,
        });
      }
      return Promise.resolve({});
    });

    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <PluginViewFrame
            canonicalId="@aify/artifacts"
            displayMode="panel"
            entry="ui://aify-artifacts/workbench"
            permissions={["clipboardWrite"]}
            sessionId="sess-no-ai"
            title="Tutor"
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
              id: 71,
              method: "ui/ai-complete",
              params: { artifactKey: "tutor", prompt: "hello" },
            },
          })
        );
        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      });

      const reply = (
        postMessageSpy.mock.calls.find(
          (call) => ((call as unknown[])[0] as { id?: number })?.id === 71
        ) as unknown[] | undefined
      )?.[0] as { error?: { code?: number; message?: string } } | undefined;

      expect({
        code: reply?.error?.code,
        message: reply?.error?.message,
        dialogOpen:
          container.querySelector('[data-part="plugin-ai-consent-dialog"]') !==
          null,
        requestedAiRpc: rpcCalls.some(
          (name) => name === "getAiInfo" || name === "completeAi"
        ),
      }).toStrictEqual({
        code: JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
        message:
          "ui/ai-complete requires a session-bound view declaring aiComplete permission.",
        dialogOpen: false,
        requestedAiRpc: false,
      });
    } finally {
      await act(() => {
        root.unmount();
        return Promise.resolve();
      });
    }
  });

  test("rejects bridge actions while the view cannot activate", async () => {
    const rpcCalls: string[] = [];
    vi.spyOn(link, "call").mockImplementation((path) => {
      rpcCalls.push(path.at(-1) ?? "");
      if (path.at(-1) === "createRenderTicket") {
        return Promise.resolve({
          ticket: "t-hidden",
          renderUrl: "/api/plugin-sandbox/render/t-hidden",
          trust: "untrusted-content",
          entry: "ui://aify-artifacts/workbench",
          expiresAt: Date.now() + 60_000,
        });
      }
      return Promise.resolve({});
    });
    Object.defineProperty(navigator, "userActivation", {
      configurable: true,
      value: { hasBeenActive: true, isActive: true },
    });
    const prefill = vi.fn<() => void>();
    const requestDisplayMode = vi.fn<() => void>();
    const openWindow = vi.spyOn(window, "open").mockReturnValue(null);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <PluginViewFrame
            canonicalId="@aify/artifacts"
            displayMode="panel"
            entry="ui://aify-artifacts/workbench"
            onCanActivate={() => false}
            onPrefillComposer={prefill}
            onRequestDisplayMode={requestDisplayMode}
            permissions={["clipboardWrite", "aiComplete"]}
            sessionId="sess-hidden"
            title="Tutor"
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
      const postMessageSpy = vi.fn<() => void>();
      Object.defineProperty(iframe, "contentWindow", {
        configurable: true,
        value: { postMessage: postMessageSpy },
      });
      const requests = [
        {
          id: 81,
          method: "ui/request-display-mode",
          params: { mode: "fullscreen" },
        },
        {
          id: 82,
          method: "tools/call",
          params: { name: "artifact_list", arguments: {} },
        },
        {
          id: 83,
          method: "ui/message",
          params: {
            role: "user",
            content: [{ type: "text", text: "prefill" }],
          },
        },
        {
          id: 84,
          method: "ui/update-model-context",
          params: { content: [{ type: "text", text: "context" }] },
        },
        {
          id: 85,
          method: "ui/download-file",
          params: {
            filename: "note.txt",
            mediaType: "text/plain",
            encoding: "utf-8",
            content: "hello",
          },
        },
        {
          id: 86,
          method: "ui/open-link",
          params: { url: "https://example.com" },
        },
        {
          id: 87,
          method: "ui/clipboard-write",
          params: { text: "secret" },
        },
        {
          id: 88,
          method: "ui/ai-complete",
          params: { artifactKey: "tutor", prompt: "hello" },
        },
      ];
      await act(async () => {
        for (const request of requests) {
          window.dispatchEvent(
            new MessageEvent("message", {
              source: iframe!.contentWindow,
              data: { jsonrpc: "2.0", ...request },
            })
          );
        }
        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      });

      const replies = postMessageSpy.mock.calls.map(
        (call) => (call as unknown[])[0] as { error?: { code?: number } }
      );
      expect({
        ids: replies.map((reply) => reply.error?.code),
        prefillCalls: prefill.mock.calls.length,
        displayModeCalls: requestDisplayMode.mock.calls.length,
        openWindowCalls: openWindow.mock.calls.length,
        aiDialogOpen:
          container.querySelector('[data-part="plugin-ai-consent-dialog"]') !==
          null,
        rpcCalls: rpcCalls.filter((name) => name !== "createRenderTicket"),
      }).toStrictEqual({
        ids: requests.map(() => JSON_RPC_ERROR_CODES.PERMISSION_DENIED),
        prefillCalls: 0,
        displayModeCalls: 0,
        openWindowCalls: 0,
        aiDialogOpen: false,
        rpcCalls: [],
      });
    } finally {
      await act(() => {
        root.unmount();
        return Promise.resolve();
      });
    }
  });

  test("pushes ui/notifications/file-opened once and supports Open with switching in PluginFileViewerHost", async () => {
    const rpcCalls: { path: readonly string[]; input: unknown }[] = [];
    vi.spyOn(link, "call").mockImplementation((path, input) => {
      rpcCalls.push({ path, input });
      const procedure = path.at(-1);
      if (procedure === "listSessionViews") {
        return Promise.resolve({
          items: [
            {
              canonicalId: "@aify/slides",
              viewId: "deck",
              slot: "fileViewer",
              origin: "plugin",
              scope: "session",
              title: "Slides Deck",
              entry: "./ui/deck.html",
              trust: "untrusted-content",
              extensions: [".slides.md"],
              mediaTypes: ["text/markdown"],
            },
          ],
        });
      }
      if (procedure === "createRenderTicket") {
        return Promise.resolve({
          ticket: "t-file",
          renderUrl: "/api/plugin-sandbox/render/t-file",
          fileUrl: "/api/plugin-sandbox/render/t-file/__file",
          trust: "untrusted-content",
          entry: "./ui/deck.html",
          expiresAt: Date.now() + 60_000,
        });
      }
      return Promise.resolve({});
    });

    const storageMap = new Map<string, string>();
    const originalStorage = Object.getOwnPropertyDescriptor(
      window,
      "localStorage"
    );
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storageMap.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storageMap.set(key, value);
        },
        removeItem: (key: string) => {
          storageMap.delete(key);
        },
      },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, networkMode: "always" } },
    });
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <QueryClientProvider client={queryClient}>
            <PluginFileViewerHost
              builtIn={{ viewer: "markdown", supportsSourceToggle: true }}
              bytes={42}
              fileTarget={{
                source: "workspace",
                sessionId: "sess-fv",
                path: "demo.slides.md",
              }}
              mediaType="text/markdown"
              name="demo.slides.md"
              path="demo.slides.md"
              sessionId="sess-fv"
            >
              <div data-part="builtin-markdown">Built-in Markdown</div>
            </PluginFileViewerHost>
          </QueryClientProvider>
        );
        await new Promise((resolve) => {
          setTimeout(resolve, 60);
        });
      });

      await vi.waitFor(() => {
        const found = [...container.querySelectorAll("button")].some((btn) =>
          btn.textContent?.includes("Slides Deck")
        );
        expect(found).toBeTruthy();
      });

      expect(
        container.querySelector('[data-part="builtin-markdown"]')
      ).not.toBeNull();
      const slidesBtn = [...container.querySelectorAll("button")].find((btn) =>
        btn.textContent?.includes("Slides Deck")
      );
      expect(slidesBtn).toBeDefined();

      await act(async () => {
        slidesBtn?.click();
        await new Promise((resolve) => {
          setTimeout(resolve, 35);
        });
      });

      expect(storageMap.get("aify:file-viewer-pref:.slides.md")).toBe(
        "@aify/slides:deck"
      );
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
              id: 77,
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
          setTimeout(resolve, 15);
        });
      });

      const fileOpenedCalls = postMessageSpy.mock.calls.filter((call) => {
        const payload = (call as unknown[])[0] as { method?: string };
        return payload?.method === "ui/notifications/file-opened";
      });
      const firstFileOpened = (
        fileOpenedCalls[0] as unknown[] | undefined
      )?.[0] as
        | { params?: { fileUrl?: string; path?: string; bytes?: number } }
        | undefined;
      const ticketCall = rpcCalls.find(
        (c) => c.path.at(-1) === "createRenderTicket"
      );

      expect({
        fileOpenedCount: fileOpenedCalls.length,
        fileUrlEndsWith: firstFileOpened?.params?.fileUrl?.endsWith(
          "/api/plugin-sandbox/render/t-file/__file"
        ),
        path: firstFileOpened?.params?.path,
        bytes: firstFileOpened?.params?.bytes,
        passedFileTarget: ticketCall?.input,
      }).toStrictEqual({
        fileOpenedCount: 1,
        fileUrlEndsWith: true,
        path: "demo.slides.md",
        bytes: 42,
        passedFileTarget: {
          sessionId: "sess-fv",
          canonicalId: "@aify/slides",
          viewId: "deck",
          fileTarget: {
            source: "workspace",
            sessionId: "sess-fv",
            path: "demo.slides.md",
          },
        },
      });
    } finally {
      if (originalStorage) {
        Object.defineProperty(window, "localStorage", originalStorage);
      }
      await act(() => {
        root.unmount();
        return Promise.resolve();
      });
    }
  });
});
