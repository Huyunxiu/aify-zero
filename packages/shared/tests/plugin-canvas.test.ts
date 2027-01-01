import { describe, expect, it } from "vitest";

import { isSandboxUrl, sandboxOriginFor } from "../src/app-url";
import {
  INLINE_VIEW_MAX_HEIGHT_PX,
  INLINE_VIEW_MIN_HEIGHT_PX,
  clampInlineViewHeight,
  extractUiMessageText,
  extractUiModelContextText,
  hasPhase1RunnableCapabilities,
  isAllowedExternalLinkUrl,
  isLoopbackOrPrivateHost,
  parseInlineViewFence,
  validateAifyPluginManifest,
} from "../src/plugin";

describe(parseInlineViewFence, () => {
  it("parses a single-line handle id", () => {
    expect(parseInlineViewFence("v1\n")).toStrictEqual({ id: "v1" });
  });

  it("parses key-value lines and clamps height into [180, 520]", () => {
    expect(parseInlineViewFence("id: chart-1\nheight: 999")).toStrictEqual({
      id: "chart-1",
      height: INLINE_VIEW_MAX_HEIGHT_PX,
    });
    expect(parseInlineViewFence("id: chart-2\nheight: 40")).toStrictEqual({
      id: "chart-2",
      height: INLINE_VIEW_MIN_HEIGHT_PX,
    });
    expect(parseInlineViewFence("id: chart-3\nheight: 360")).toStrictEqual({
      id: "chart-3",
      height: 360,
    });
  });

  it("rejects empty or invalid bodies", () => {
    expect(parseInlineViewFence("   \n")).toBeNull();
    expect(parseInlineViewFence("height: 300")).toBeNull();
    expect(parseInlineViewFence("id: ../bad")).toBeNull();
    expect(parseInlineViewFence("not valid\nsecond line")).toBeNull();
  });

  it("clamps non-finite heights to minimum", () => {
    expect(clampInlineViewHeight(Number.NaN)).toBe(INLINE_VIEW_MIN_HEIGHT_PX);
  });
});

describe("plugin-canvas URL and network helpers", () => {
  it("builds and recognizes sandbox URLs", () => {
    const origin = sandboxOriginFor("AbC_123");
    expect(origin).toBe("aify-sandbox://abc123");
    expect(isSandboxUrl(`${origin}/proxy.html`)).toBeTruthy();
    expect(isSandboxUrl("aify-app://app/")).toBeFalsy();
  });

  it("allows only http and https external links", () => {
    const jsUrl = ["javascript", "alert(1)"].join(":");
    expect(isAllowedExternalLinkUrl("https://example.com/docs")).toBeTruthy();
    expect(isAllowedExternalLinkUrl("http://example.com")).toBeTruthy();
    expect(isAllowedExternalLinkUrl(jsUrl)).toBeFalsy();
    expect(isAllowedExternalLinkUrl("file:///etc/passwd")).toBeFalsy();
  });

  it("blocks loopback and private hosts for SSRF protection", () => {
    const blocked = [
      "localhost",
      "localhost.",
      "api.localhost.",
      "127.0.0.1",
      "192.168.1.5",
      "10.0.0.2",
      "172.16.0.1",
      "169.254.169.254",
      "::1",
      "[::1]",
      "::",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:0:127.0.0.1",
      "::ffff:0:7f00:1",
      "64:ff9b::7f00:1",
      "::7f00:1",
      "::1::2",
      "::ffff:999.1.1.1",
      "fd00::1",
      "fe80::1",
      "fec0::1",
      "ff02::1",
      "192.0.0.1",
      "192.0.2.1",
      "192.88.99.1",
      "198.18.0.1",
      "198.51.100.1",
      "203.0.113.1",
      "224.0.0.1",
      "2002:7f00:1::",
      "2001:0:4136:e378::1",
      "2001:db8::1",
      "64:ff9b:1::7f00:1",
      "100::1",
      "metadata.local",
      "service.internal",
      "local",
      "internal",
    ];
    expect(blocked.every((host) => isLoopbackOrPrivateHost(host))).toBeTruthy();
    expect(
      [
        "api.example.com",
        "fc2.com",
        "fdic.gov",
        "8.8.8.8",
        "2606:4700::1111",
        "::ffff:8.8.8.8",
        "::ffff:808:808",
        "64:ff9b::8.8.8.8",
        "64:ff9b::808:808",
      ].map((host) => isLoopbackOrPrivateHost(host))
    ).toStrictEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it("flattens ui/message and ui/update-model-context text payloads", () => {
    expect(
      extractUiMessageText({
        content: [
          { type: "text", text: "a" },
          { type: "text", text: "b" },
        ],
      })
    ).toBe("a\nb");
    expect(extractUiModelContextText({ content: "state=ready" })).toBe(
      "state=ready"
    );
  });
});

describe("plugin manifest UI declarations", () => {
  it("accepts runnable ui toolViews and fileViewers with trust tiers", () => {
    const result = validateAifyPluginManifest({
      manifestVersion: 1,
      name: "canvas-demo",
      version: "1.0.0",
      ui: {
        toolViews: [
          {
            id: "chart",
            title: "Chart",
            server: "main",
            tools: ["render_chart"],
            entry: "./ui/chart/index.html",
            trust: "untrusted-content",
            allowedTools: ["save_data"],
          },
        ],
        fileViewers: [
          {
            id: "sheet-viewer",
            title: "Sheet Viewer",
            extensions: [".xlsx"],
            mediaTypes: [
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ],
            entry: "./ui/sheet/index.html",
            trust: "plugin",
          },
        ],
      },
    });

    expect(result.ok).toBeTruthy();
    if (!result.ok) {
      return;
    }
    expect(hasPhase1RunnableCapabilities(result.manifest)).toBeTruthy();
    expect(result.hasPhase2Declarations).toBeFalsy();
    expect(result.manifest.ui?.toolViews?.[0]?.trust).toBe("untrusted-content");
    expect(result.manifest.ui?.fileViewers?.[0]?.extensions).toStrictEqual([
      ".xlsx",
    ]);
  });

  it("treats fileViewers-only plugins as runnable with no reserved warning", () => {
    const result = validateAifyPluginManifest({
      manifestVersion: 1,
      name: "slides-viewer",
      version: "1.0.0",
      ui: {
        fileViewers: [
          {
            id: "deck",
            title: "Deck Viewer",
            extensions: [".slides.md"],
            entry: "./ui/deck/index.html",
          },
        ],
      },
    });

    expect(result.ok).toBeTruthy();
    if (!result.ok) {
      return;
    }
    expect(hasPhase1RunnableCapabilities(result.manifest)).toBeTruthy();
    expect(result.hasPhase2Declarations).toBeFalsy();
  });

  it("treats UI-only toolViews/panelTabs/pages without fileViewers as runnable with no reserved warning", () => {
    const result = validateAifyPluginManifest({
      manifestVersion: 1,
      name: "panel-only",
      version: "1.0.0",
      ui: {
        pages: [
          {
            id: "home",
            title: "Home",
            entry: "./ui/home/index.html",
          },
        ],
      },
    });

    expect(result.ok).toBeTruthy();
    if (!result.ok) {
      return;
    }
    expect(hasPhase1RunnableCapabilities(result.manifest)).toBeTruthy();
    expect(result.hasPhase2Declarations).toBeFalsy();
  });

  it("rejects escaping fileViewer extensions", () => {
    const result = validateAifyPluginManifest({
      manifestVersion: 1,
      name: "bad-viewer",
      version: "1.0.0",
      ui: {
        fileViewers: [
          {
            id: "bad",
            title: "Bad",
            extensions: ["../xlsx"],
            entry: "./ui/bad.html",
          },
        ],
      },
    });
    expect(result.ok).toBeFalsy();
  });
});
