import { extractInlineViewHandles } from "@workspace/shared/plugin";
import { describe, expect, it } from "vitest";

import { filterInstalledPlugins } from "../src/blocks/capabilities/plugins/capabilities-plugins-section";
import { pluginCapabilityOrigin } from "../src/blocks/capabilities/plugins/plugin-queries";
import { createComposerDraft } from "../src/blocks/composer/composer-draft";
import {
  initialPanelState,
  panelReducer,
} from "../src/blocks/session-panel/tabs";
import { extractTurnPluginViews } from "../src/blocks/transcript/assistant-entries";

describe("Inline View handle extraction & deduplication", () => {
  it("extracts valid aify-view fence handles synchronously from prose", () => {
    const markdown = [
      "Intro paragraph.",
      "",
      "```aify-view",
      "v-11223344",
      "```",
      "",
      "Second paragraph.",
      "",
      "```aify-view",
      "id: v-aabbccdd",
      "height: 360",
      "```",
    ].join("\n");

    const handles = extractInlineViewHandles(markdown);
    expect(handles.has("v-11223344")).toBeTruthy();
    expect(handles.has("v-aabbccdd")).toBeTruthy();
    expect(handles.size).toBe(2);
  });

  it("extracts uiRef items from both dynamic-tool and deferred tool-call-tool parts", () => {
    const uiRefA = {
      snapshotId: "s1",
      viewHandle: "v-1",
      canonicalId: "@aify/demo",
      viewId: "chart",
      title: "Chart",
      entry: "./ui/chart.html",
      trust: "untrusted-content" as const,
      serverKey: "main",
      serverName: "demo",
      toolName: "render",
    };
    const uiRefB = { ...uiRefA, snapshotId: "s2", viewHandle: "v-2" };

    const extracted = extractTurnPluginViews([
      {
        id: "step-1",
        type: "assistant",
        createdAt: 1,
        status: "done",
        content: [
          {
            type: "dynamic-tool",
            toolCallId: "tc-1",
            toolName: "demo__render",
            pluginId: "mcp:demo",
            state: "output-available",
            input: {},
            output: { output: "raw A", metadata: { uiRef: uiRefA } },
          },
          {
            type: "tool-call-tool",
            toolCallId: "tc-2",
            state: "output-available",
            input: { name: "demo__render", input: {} },
            output: { output: "raw B", metadata: { uiRef: uiRefB } },
          },
          {
            type: "tool-call-tool",
            toolCallId: "tc-3",
            state: "input-streaming",
            input: { name: "demo__build", input: { code: "<div>" } },
          },
        ],
      } as never,
    ]);

    expect(extracted.views.map((v) => v.viewHandle)).toStrictEqual([
      "v-1",
      "v-2",
    ]);
    expect(extracted.rawTextByHandle.get("v-1")).toBe("raw A");
    expect(extracted.streaming).toHaveLength(1);
    expect(extracted.streaming[0]?.toolName).toBe("demo__build");
  });
});

describe("SessionPanel plugin-view reducer", () => {
  it("opens and deduplicates docked plugin-view tabs by viewKey", () => {
    const start = initialPanelState("tab-1");
    const pv = {
      canonicalId: "@aify/demo",
      viewId: "chart",
      viewKey: "@aify/demo:chart:s1",
      title: "Sales Chart",
      entry: "./ui/chart.html",
      trust: "plugin" as const,
    };
    const opened = panelReducer(start, {
      id: "tab-2",
      type: "openPluginView",
      pluginView: pv,
    });
    expect(opened.tabs).toHaveLength(1);
    expect(opened.tabs[0]?.view).toBe("plugin-view");

    const reopened = panelReducer(opened, {
      id: "tab-3",
      type: "openPluginView",
      pluginView: pv,
    });
    expect(reopened.tabs).toHaveLength(1);
    expect(reopened.activeId).toBe(opened.activeId);
  });
});

describe("ComposerDraft.setText", () => {
  it("writes text directly into the draft and editor port without sending", () => {
    const writes: [unknown, string][] = [];
    const draft = createComposerDraft({
      ports: {
        createObjectUrl: () => "blob:1",
        readAsDataUrl: () => Promise.resolve(null),
        revokeObjectUrl: () => undefined,
      },
    });
    draft.setEditor({
      clear: () => undefined,
      write: (doc, text) => writes.push([doc, text]),
    });

    draft.setText("Revise heading color");
    expect(draft.getState().text).toBe("Revise heading color");
    expect(draft.getState().isEmpty).toBeFalsy();
    expect(writes).toStrictEqual([[null, "Revise heading color"]]);
  });
});

describe("Capabilities builtin plugin origin filter", () => {
  it("classifies installMode builtin as builtin origin and filters accurately", () => {
    const builtIn = {
      record: {
        installId: "builtin:@aify/demo",
        canonicalId: "@aify/demo",
        kind: "plugin",
        installMode: "builtin",
        localPath: null,
      },
      manifest: { name: "demo", displayName: "Demo", description: "" },
    } as never;
    const thirdParty = {
      record: {
        installId: "ext-1",
        canonicalId: "@ext/tool",
        kind: "plugin",
        installMode: "managed-copy",
        localPath: null,
      },
      manifest: { name: "tool", displayName: "Tool", description: "" },
    } as never;

    expect(pluginCapabilityOrigin(builtIn)).toBe("builtin");
    expect(
      filterInstalledPlugins([builtIn, thirdParty], "builtin", "")
    ).toHaveLength(1);
    expect(
      filterInstalledPlugins([builtIn, thirdParty], "plugin", "")
    ).toHaveLength(1);
  });
});
