import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import type { HonoEnv } from "../src/hono-env";
import { BuiltInPluginRegistry } from "../src/plugin/builtin-plugins";
import { createPluginCanvasService } from "../src/plugin/canvas/canvas-service";
import { PluginModelContextStore } from "../src/plugin/canvas/model-context-store";
import {
  buildPluginViewCsp,
  PluginRenderTicketStore,
} from "../src/plugin/canvas/render-ticket";
import { registerPluginSandboxRoutes } from "../src/plugin/canvas/sandbox-proxy.route";
import { PluginToolSnapshotStore } from "../src/plugin/canvas/snapshot-store";
import { authorizeAndCallCanvasTool } from "../src/plugin/canvas/tool-authorization";
import { openTestStore } from "./helpers";

describe(BuiltInPluginRegistry, () => {
  it("validates manifests, toggles enabled state, and suppresses views when disabled", () => {
    const registry = new BuiltInPluginRegistry();
    registry.register({
      canonicalId: "@aify/demo-canvas",
      dataDir: "/tmp/demo-canvas",
      manifest: {
        manifestVersion: 1,
        name: "demo-canvas",
        version: "1.0.0",
        displayName: "Demo Canvas",
        ui: {
          toolViews: [
            {
              id: "card",
              title: "Card",
              server: "main",
              tools: ["render"],
              entry: "./ui/card.html",
              trust: "untrusted-content",
              allowedTools: ["save"],
            },
          ],
          pages: [
            {
              id: "library",
              title: "Library",
              entry: "./ui/library.html",
            },
          ],
        },
      },
    });

    const def = registry.get("@aify/demo-canvas")!;
    expect(registry.toInstallRecord(def).installMode).toBe("builtin");
    expect(registry.listViewDescriptors(def)).toHaveLength(2);

    registry.setEnabled("@aify/demo-canvas", false);
    expect(registry.isEnabled("@aify/demo-canvas")).toBeFalsy();
    expect(registry.listViewDescriptors(def)).toHaveLength(0);
  });
});

describe(buildPluginViewCsp, () => {
  it("forces zero egress for untrusted-content regardless of declared or approved domains", () => {
    const csp = buildPluginViewCsp({
      trust: "untrusted-content",
      isDynamicResource: true,
      serverOrigin: "https://api.example.com",
      csp: { connectDomains: ["https://cdn.example.com"] },
      approvedDomains: ["https://cdn.example.com"],
      hostOrigin: "http://127.0.0.1:3000",
    });
    expect(csp).toContain("sandbox allow-scripts");
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toContain("example.com");
  });

  it("auto-allows only the MCP server HTTPS origin for dynamic plugin views and blocks loopback SSRF", () => {
    const csp = buildPluginViewCsp({
      trust: "plugin",
      isDynamicResource: true,
      serverOrigin: "https://mcp.example.com",
      csp: {
        connectDomains: [
          "https://127.0.0.1:9000",
          "https://third-party.example.com",
        ],
      },
      approvedDomains: [],
      hostOrigin: "http://localhost:3000",
    });
    expect(csp).toContain("connect-src https://mcp.example.com");
    expect(csp).not.toContain("127.0.0.1");
    expect(csp).not.toContain("third-party.example.com");
  });
});

describe("PluginCanvasService security and quotas", () => {
  it("enforces untrusted-content allowedTools and owning-server scope on callViewTool", async () => {
    const builtInPlugins = new BuiltInPluginRegistry();
    builtInPlugins.register({
      canonicalId: "@aify/demo",
      dataDir: "/tmp/demo",
      manifest: {
        manifestVersion: 1,
        name: "demo",
        version: "1.0.0",
        ui: {
          toolViews: [
            {
              id: "widget",
              title: "Widget",
              server: "main",
              tools: ["open"],
              entry: "./ui/widget.html",
              trust: "untrusted-content",
              allowedTools: ["save_note"],
            },
          ],
        },
      },
    });
    const callAuthorizedTool = vi
      .fn<() => Promise<{ content: { type: "text"; text: string }[] }>>()
      .mockResolvedValue({ content: [{ type: "text", text: "saved" }] });
    const service = createPluginCanvasService({
      pluginService: {
        listLoadedRecords: () => [],
      },
      builtInPlugins,
      snapshots: new PluginToolSnapshotStore(),
      modelContext: new PluginModelContextStore(),
      tickets: new PluginRenderTicketStore(),
      callAuthorizedTool,
    });

    const deniedTool = await service.callViewTool({
      canonicalId: "@aify/demo",
      viewId: "widget",
      toolName: "delete_all",
      args: {},
    });
    expect(deniedTool).toMatchObject({
      ok: false,
      code: "PERMISSION_DENIED",
    });

    const deniedServer = await service.callViewTool({
      canonicalId: "@aify/demo",
      viewId: "widget",
      serverKey: "other",
      toolName: "save_note",
      args: {},
    });
    expect(deniedServer.ok).toBeFalsy();

    const allowed = await service.callViewTool({
      canonicalId: "@aify/demo",
      viewId: "widget",
      toolName: "save_note",
      args: { text: "hi" },
    });
    expect(allowed.ok).toBeTruthy();
    expect(callAuthorizedTool).toHaveBeenCalledOnce();
  });

  it("enforces 8 KB per-view and 24 KB per-session caps on model context", () => {
    const store = new PluginModelContextStore();
    expect(
      store.set({
        sessionId: "s1",
        viewKey: "v1",
        title: "V1",
        content: "x".repeat(8193),
      }).ok
    ).toBeFalsy();

    const chunk = "a".repeat(8000);
    expect(
      store.set({ sessionId: "s1", viewKey: "v1", title: "V1", content: chunk })
        .ok
    ).toBeTruthy();
    expect(
      store.set({ sessionId: "s1", viewKey: "v2", title: "V2", content: chunk })
        .ok
    ).toBeTruthy();
    expect(
      store.set({ sessionId: "s1", viewKey: "v3", title: "V3", content: chunk })
        .ok
    ).toBeTruthy();
    expect(
      store.set({ sessionId: "s1", viewKey: "v4", title: "V4", content: chunk })
        .ok
    ).toBeFalsy();
  });

  it("serves Sandbox Proxy HTML with strict CSP headers and rejects unknown tickets", async () => {
    const app = new Hono<HonoEnv>();
    const tickets = new PluginRenderTicketStore();
    registerPluginSandboxRoutes(app, tickets);

    const missing = await app.request("/api/plugin-sandbox/render/nope");
    const minted = tickets.mint({
      canonicalId: "@aify/demo",
      viewId: "card",
      entry: "ui://demo/card",
      trust: "untrusted-content",
      approvedDomains: [],
      htmlContent: "<h1>Hello</h1>",
    });
    const res = await app.request(
      `/api/plugin-sandbox/render/${minted.ticket}`
    );
    const csp = res.headers.get("content-security-policy") ?? "";
    expect([
      missing.status,
      res.status,
      res.headers.get("x-content-type-options"),
    ]).toStrictEqual([404, 200, "nosniff"]);
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toContain("allow-same-origin");
    await expect(res.text()).resolves.toBe("<h1>Hello</h1>");
  });
});

describe("SessionStore.listAncestorSessionIds", () => {
  it("walks fork ancestry upward including soft-deleted ancestors", async () => {
    const testStore = await openTestStore("aify-canvas-ancestry-");
    const { store } = testStore;
    try {
      await store.saveSession({
        id: "root",
        botId: "default",
        title: "Root",
        kind: "main",
        status: "idle",
        approvalPolicy: "edit",
        createdAt: new Date(1),
        updatedAt: new Date(1),
      });
      await store.saveSession({
        id: "mid",
        botId: "default",
        title: "Mid",
        kind: "main",
        status: "idle",
        approvalPolicy: "edit",
        forkedFromSessionId: "root",
        createdAt: new Date(2),
        updatedAt: new Date(2),
      });
      await store.saveSession({
        id: "leaf",
        botId: "default",
        title: "Leaf",
        kind: "main",
        status: "idle",
        approvalPolicy: "edit",
        forkedFromSessionId: "mid",
        createdAt: new Date(3),
        updatedAt: new Date(3),
      });
      await store.deleteSession("mid", new Date(4));

      const ancestors = await store.listAncestorSessionIds("leaf");
      expect(ancestors).toStrictEqual(["mid", "root"]);
    } finally {
      testStore.close();
    }
  });
});

describe("Plugin Canvas security hardening", () => {
  it("requires explicit approval for declared domains on static plugin views", () => {
    const unapproved = buildPluginViewCsp({
      trust: "plugin",
      isDynamicResource: false,
      csp: {
        connectDomains: ["https://api.example.com"],
        resourceDomains: ["https://cdn.example.com"],
      },
      approvedDomains: [],
    });
    const approved = buildPluginViewCsp({
      trust: "plugin",
      isDynamicResource: false,
      csp: {
        connectDomains: ["https://api.example.com"],
        resourceDomains: ["https://cdn.example.com"],
      },
      approvedDomains: ["https://api.example.com"],
    });
    expect(unapproved).toContain("connect-src 'none'");
    expect(approved).toContain("connect-src https://api.example.com");
    expect(approved).not.toContain("https://cdn.example.com");
  });

  it("ignores disabled ui components on BuiltInPluginRegistry and cleans session state on delete", () => {
    const registry = new BuiltInPluginRegistry();
    registry.register({
      canonicalId: "@aify/demo",
      dataDir: "/tmp/demo",
      manifest: {
        manifestVersion: 1,
        name: "demo",
        version: "1.0.0",
        ui: {
          pages: [
            { id: "p1", title: "P1", entry: "./ui/p1.html" },
            { id: "p2", title: "P2", entry: "./ui/p2.html" },
          ],
        },
      },
    });
    registry.setComponentDisabled("@aify/demo", "ui:p1", true);
    const snapshots = new PluginToolSnapshotStore();
    const modelContext = new PluginModelContextStore();
    const savedSnapshot = snapshots.save({
      sessionId: "s-del",
      canonicalId: "@aify/demo",
      viewId: "p2",
      serverKey: "main",
      toolName: "run",
      toolInput: {},
      result: { content: [] },
    });
    modelContext.set({
      sessionId: "s-del",
      viewKey: "k1",
      title: "T",
      content: "hi",
    });
    const service = createPluginCanvasService({
      pluginService: { listLoadedRecords: () => [] },
      builtInPlugins: registry,
      snapshots,
      modelContext,
      tickets: new PluginRenderTicketStore(),
    });
    expect(service.listOperatorPages().map((p) => p.viewId)).toStrictEqual([
      "p2",
    ]);
    service.deleteSession("s-del");
    expect(service.listModelContext("s-del")).toStrictEqual([]);
    expect(
      service.getToolSnapshot("s-del", savedSnapshot!.snapshotId)
    ).toBeNull();
    expect(
      service.resolveViewTarget({ canonicalId: "@aify/demo", viewId: "p1" })
    ).toBeNull();
  });

  it("blocks invalid percent-encoding and sets CSP on proxy=1 wrapper", async () => {
    const app = new Hono<HonoEnv>();
    const tickets = new PluginRenderTicketStore();
    registerPluginSandboxRoutes(app, tickets);
    const badPath = await app.request("/api/plugin-sandbox/render/t1/%E0%A4%A");
    const proxyRes = await app.request("/api/plugin-sandbox/render/t1?proxy=1");
    expect(badPath.status).toBe(400);
    expect(proxyRes.headers.get("content-security-policy")).toContain(
      "default-src 'none'"
    );
  });
});

function makeCanvasTestServer(
  name = "demo",
  canonicalId = "@aify/demo",
  serverKey = "main"
) {
  return {
    id: `builtin:${canonicalId}:${serverKey}`,
    name,
    enabled: true,
    autoApprove: false,
    exposure: "direct" as const,
    transport: {
      type: "stdio" as const,
      command: "__in_process__",
      args: [],
      env: {},
    },
    runtime: {
      origin: "builtin" as const,
      serverIdentity: `builtin:${canonicalId}:${serverKey}`,
      configFingerprint: "fp",
      transportDigest: "td",
      canonicalId,
      serverKey,
    },
  };
}

describe(authorizeAndCallCanvasTool, () => {
  it("enforces _meta.ui.visibility, standalone readonly policy, and redacts secrets", async () => {
    const server = makeCanvasTestServer();
    const callTool = vi
      .fn<() => Promise<{ content: { type: "text"; text: string }[] }>>()
      .mockResolvedValue({
        content: [{ type: "text", text: "token=SUPER_SECRET" }],
      });
    const manager = {
      findServerByPlugin: () => server,
      findServerByName: () => server,
      hasServer: () => true,
      resolveTool: (fullName: string) => {
        if (fullName === "demo__hidden") {
          return {
            server,
            definition: {
              name: "hidden",
              inputSchema: {},
              meta: { ui: { visibility: ["model"] } },
            },
          };
        }
        return {
          server,
          definition: {
            name: "read_it",
            inputSchema: {},
            annotations: { readOnlyHint: true },
          },
        };
      },
      acquire: () =>
        Promise.resolve({
          status: "ready" as const,
          tools: [],
          callTool,
          release: () => undefined,
        }),
    };

    await expect(
      authorizeAndCallCanvasTool(
        {
          mcpManager: manager,
          getSession: () => Promise.resolve(null),
          loadAllowRules: () => Promise.resolve([]),
        },
        {
          canonicalId: "@aify/demo",
          serverKey: "main",
          toolName: "hidden",
          args: {},
        }
      )
    ).rejects.toThrow("not visible to Plugin Views");

    const redacted = await authorizeAndCallCanvasTool(
      {
        mcpManager: manager,
        getSession: () =>
          Promise.resolve({
            id: "s1",
            botId: "b1",
            projectId: null,
            approvalPolicy: "readonly" as const,
          }),
        loadAllowRules: () => Promise.resolve([]),
        getRedactor: () =>
          Promise.resolve((text: string) =>
            text.replaceAll("SUPER_SECRET", "[REDACTED]")
          ),
      },
      {
        sessionId: "s1",
        canonicalId: "@aify/demo",
        serverKey: "main",
        toolName: "read_it",
        args: {},
      }
    );
    expect(redacted.content).toStrictEqual([
      { type: "text", text: "token=[REDACTED]" },
    ]);
  });

  it("denies mutating tools without a session and honors PreToolUse hook denial", async () => {
    const server = makeCanvasTestServer();
    const manager = {
      findServerByPlugin: () => server,
      findServerByName: () => server,
      hasServer: () => true,
      resolveTool: () => ({
        server,
        definition: { name: "mutate_it", inputSchema: {} },
      }),
      acquire: vi.fn<() => Promise<never>>(),
    };
    await expect(
      authorizeAndCallCanvasTool(
        {
          mcpManager: manager,
          getSession: () => Promise.resolve(null),
          loadAllowRules: () => Promise.resolve([]),
        },
        {
          canonicalId: "@aify/demo",
          serverKey: "main",
          toolName: "mutate_it",
          args: {},
        }
      )
    ).rejects.toThrow(
      "requires a session or read-only annotation on standalone Plugin Pages"
    );

    await expect(
      authorizeAndCallCanvasTool(
        {
          mcpManager: manager,
          getSession: () =>
            Promise.resolve({
              id: "s1",
              botId: "b1",
              projectId: null,
              approvalPolicy: "unrestricted" as const,
            }),
          loadAllowRules: () => Promise.resolve([]),
          hooks: {
            runPreToolUse: () =>
              Promise.resolve({
                decision: "deny" as const,
                reason: "blocked by hook",
              }),
            runPostToolUse: () => Promise.resolve(),
          },
        },
        {
          sessionId: "s1",
          canonicalId: "@aify/demo",
          serverKey: "main",
          toolName: "mutate_it",
          args: {},
        }
      )
    ).rejects.toThrow("blocked by hook");
    expect(manager.acquire).not.toHaveBeenCalled();
  });
});
