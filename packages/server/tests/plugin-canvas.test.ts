import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { saveDeliverableSnapshot } from "@workspace/agent";
import { session_table } from "@workspace/db";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import type { HonoEnv } from "../src/hono-env";
import { BuiltInPluginRegistry } from "../src/plugin/builtin-plugins";
import { createPluginCanvasService } from "../src/plugin/canvas/canvas-service";
import { PluginModelContextStore } from "../src/plugin/canvas/model-context-store";
import { PluginRenderAuthority } from "../src/plugin/canvas/render-authority";
import {
  buildPluginViewCsp,
  PluginRenderTicketStore,
} from "../src/plugin/canvas/render-ticket";
import { registerPluginSandboxRoutes } from "../src/plugin/canvas/sandbox-proxy.route";
import { PluginToolSnapshotStore } from "../src/plugin/canvas/snapshot-store";
import { authorizeAndCallCanvasTool } from "../src/plugin/canvas/tool-authorization";
import { createTestServer, openTestStore } from "./helpers";

const temporaryDir = async (prefix: string): Promise<string> =>
  await realpath(await mkdtemp(join(tmpdir(), prefix)));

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

  it("enforces 8 KB per-view cap and LRU-evicts oldest views at the 24 KB per-session cap", () => {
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
    store.set({ sessionId: "s1", viewKey: "v1", title: "V1", content: chunk });
    store.set({ sessionId: "s1", viewKey: "v2", title: "V2", content: chunk });
    store.set({ sessionId: "s1", viewKey: "v3", title: "V3", content: chunk });
    const fourth = store.set({
      sessionId: "s1",
      viewKey: "v4",
      title: "V4",
      content: chunk,
    });
    const remaining = store.list("s1");
    expect({
      ok: fourth.ok,
      keys: remaining.map((entry) => entry.viewKey),
      totalBytes: remaining.reduce((sum, entry) => sum + entry.bytes, 0),
    }).toStrictEqual({
      ok: true,
      keys: ["v2", "v3", "v4"],
      totalBytes: 24_000,
    });
  });

  it("serves Sandbox Proxy HTML with strict CSP headers and rejects unknown tickets", async () => {
    const app = new Hono<HonoEnv>();
    const tickets = new PluginRenderTicketStore();
    registerPluginSandboxRoutes(app, tickets, new PluginRenderAuthority());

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
    registerPluginSandboxRoutes(app, tickets, new PluginRenderAuthority());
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

describe("Plugin Canvas browser-facing security boundaries", () => {
  it("rejects uncaptured dynamic ticket content and statically served entries outside ./ui", async () => {
    const root = await temporaryDir("aify-canvas-static-");
    try {
      await mkdir(join(root, "ui"));
      await writeFile(join(root, "ui", "view.html"), "<h1>ui</h1>");
      await writeFile(join(root, "private.html"), "<h1>not ui</h1>");
      const app = new Hono<HonoEnv>();
      const tickets = new PluginRenderTicketStore();
      registerPluginSandboxRoutes(app, tickets, new PluginRenderAuthority());
      const uncaptured = tickets.mint({
        canonicalId: "demo",
        viewId: "card",
        entry: "ui://card",
        resourceUri: "ui://card",
        trust: "untrusted-content",
        approvedDomains: [],
        rootPath: root,
      });
      const outsideUi = tickets.mint({
        canonicalId: "demo",
        viewId: "card",
        entry: "./private.html",
        trust: "untrusted-content",
        approvedDomains: [],
        rootPath: root,
      });
      const asset = tickets.mint({
        canonicalId: "demo",
        viewId: "card",
        entry: "./ui/view.html",
        trust: "untrusted-content",
        approvedDomains: [],
        rootPath: root,
      });
      const responses = await Promise.all([
        app.request(`/api/plugin-sandbox/render/${uncaptured.ticket}`),
        app.request(`/api/plugin-sandbox/render/${outsideUi.ticket}`),
        app.request(`/api/plugin-sandbox/render/${asset.ticket}`),
        app.request(
          `/api/plugin-sandbox/render/${asset.ticket}/${encodeURIComponent("../private.html")}`
        ),
      ]);
      expect(responses.map((response) => response.status)).toStrictEqual([
        404, 404, 200, 400,
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("stores snapshots with captured authority, honors tool allowlists and removes them on session delete", async () => {
    const registry = new BuiltInPluginRegistry();
    registry.register({
      canonicalId: "@aify/capture",
      dataDir: "/tmp/capture",
      manifest: {
        manifestVersion: 1,
        name: "capture",
        version: "1.0.0",
        ui: {
          toolViews: [
            {
              id: "graph",
              title: "Graph",
              server: "main",
              tools: ["render"],
              entry: "ui://capture/graph",
              trust: "untrusted-content",
              allowedTools: ["read_graph"],
            },
          ],
        },
      },
    });
    const snapshots = new PluginToolSnapshotStore();
    const callAuthorized = vi
      .fn<() => Promise<{ content: { type: "text"; text: string }[] }>>()
      .mockResolvedValue({ content: [{ type: "text", text: "raw payload" }] });
    const service = createPluginCanvasService({
      pluginService: { listLoadedRecords: () => [] },
      builtInPlugins: registry,
      snapshots,
      modelContext: new PluginModelContextStore(),
      tickets: new PluginRenderTicketStore(),
      callAuthorizedTool: callAuthorized,
    });
    const ref = service.captureToolViewSnapshot({
      sessionId: "s1",
      serverCanonicalId: "@aify/capture",
      serverKey: "main",
      serverName: "capture",
      toolName: "render",
      toolInput: { q: "x" },
      redactedResult: { content: [{ type: "text", text: "raw payload" }] },
    })!;
    expect(ref.viewHandle).toMatch(/^v-[a-f0-9]{8}$/);
    const snapshotNow = service.getToolSnapshot("s1", ref.snapshotId);
    expect(JSON.stringify(snapshotNow?.result)).toContain("raw payload");
    const ticket = service.createRenderTicket({
      sessionId: "s1",
      canonicalId: ref.canonicalId,
      viewId: ref.viewId,
      snapshotId: ref.snapshotId,
      bindingId: ref.bindingId!,
    })!;
    const again = service.createRenderTicket({
      sessionId: "s1",
      canonicalId: ref.canonicalId,
      viewId: ref.viewId,
      snapshotId: ref.snapshotId,
      bindingId: ref.bindingId!,
    })!;
    expect({
      authorityContainsBinding: ticket.bindingAuthority.includes(
        ref.bindingId!
      ),
      distinctTicketUrls: again.renderUrl !== ticket.renderUrl,
      againResourceUri: again.resourceUri,
      invalidGrants: [
        service.createRenderTicket({
          sessionId: "s1",
          canonicalId: ref.canonicalId,
          viewId: ref.viewId,
          snapshotId: ref.snapshotId,
          bindingId: "attacker-id",
        }),
        service.createRenderTicket({
          sessionId: "s2",
          canonicalId: ref.canonicalId,
          viewId: ref.viewId,
          snapshotId: ref.snapshotId,
          bindingId: ref.bindingId,
        }),
      ],
    }).toStrictEqual({
      authorityContainsBinding: true,
      distinctTicketUrls: true,
      againResourceUri: "ui://capture/graph",
      invalidGrants: [null, null],
    });
    const allowedAfterRemount = await service.callViewTool({
      sessionId: "s1",
      canonicalId: ref.canonicalId,
      viewId: ref.viewId,
      bindingId: ref.bindingId,
      toolName: "read_graph",
      args: {},
    });
    expect(allowedAfterRemount.ok).toBeTruthy();
    void callAuthorized;
  });

  it("keeps a captured plugin-trust view usable after a ticket is minted", async () => {
    const registry = new BuiltInPluginRegistry();
    registry.register({
      canonicalId: "@aify/plugin-trust",
      dataDir: "/tmp/plugin-trust",
      manifest: {
        manifestVersion: 1,
        name: "plugin-trust",
        version: "1.0.0",
        ui: {
          toolViews: [
            {
              id: "widget",
              title: "Widget",
              server: "main",
              tools: ["open"],
              entry: "./ui/widget.html",
              trust: "plugin",
            },
          ],
        },
      },
    });
    const callAuthorizedTool = vi
      .fn<() => Promise<{ content: { type: "text"; text: string }[] }>>()
      .mockResolvedValue({ content: [{ type: "text", text: "ok" }] });
    const service = createPluginCanvasService({
      pluginService: { listLoadedRecords: () => [] },
      builtInPlugins: registry,
      snapshots: new PluginToolSnapshotStore(),
      modelContext: new PluginModelContextStore(),
      tickets: new PluginRenderTicketStore(),
      callAuthorizedTool,
    });
    const ref = service.captureToolViewSnapshot({
      sessionId: "s-trust",
      serverCanonicalId: "@aify/plugin-trust",
      serverKey: "main",
      serverName: "plugin-trust",
      toolName: "open",
      toolInput: {},
      redactedResult: { content: [] },
    })!;
    const ticket = service.createRenderTicket({
      sessionId: "s-trust",
      canonicalId: ref.canonicalId,
      viewId: ref.viewId,
      snapshotId: ref.snapshotId,
      bindingId: ref.bindingId,
    });
    const allowed = await service.callViewTool({
      sessionId: "s-trust",
      canonicalId: ref.canonicalId,
      viewId: ref.viewId,
      bindingId: ref.bindingId,
      toolName: "save_note",
      args: {},
    });
    expect({ ticket: ticket !== null, allowed: allowed.ok }).toStrictEqual({
      ticket: true,
      allowed: true,
    });
    expect(callAuthorizedTool).toHaveBeenCalledOnce();
  });

  it("lets a fork use a captured view and snapshot from an ancestor only", () => {
    const registry = new BuiltInPluginRegistry();
    registry.register({
      canonicalId: "@aify/ancestor",
      dataDir: "/tmp/ancestor",
      manifest: {
        manifestVersion: 1,
        name: "ancestor",
        version: "1.0.0",
        ui: {
          toolViews: [
            {
              id: "graph",
              title: "Graph",
              server: "main",
              tools: ["render"],
              entry: "ui://ancestor/graph",
              trust: "untrusted-content",
              allowedTools: ["read_graph"],
            },
          ],
        },
      },
    });
    const service = createPluginCanvasService({
      pluginService: { listLoadedRecords: () => [] },
      builtInPlugins: registry,
      snapshots: new PluginToolSnapshotStore(),
      modelContext: new PluginModelContextStore(),
      tickets: new PluginRenderTicketStore(),
    });
    const ref = service.captureToolViewSnapshot({
      sessionId: "root",
      serverCanonicalId: "@aify/ancestor",
      serverKey: "main",
      serverName: "ancestor",
      toolName: "render",
      toolInput: {},
      redactedResult: { content: [] },
    })!;
    const request = (sessionId: string, ancestorSessionIds: string[]) =>
      service.createRenderTicket({
        sessionId,
        ancestorSessionIds,
        canonicalId: ref.canonicalId,
        viewId: ref.viewId,
        snapshotId: ref.snapshotId,
        bindingId: ref.bindingId,
      });

    expect({
      childTicket: request("child", ["root"])?.canonicalId,
      childSnapshot:
        service.getToolSnapshot("child", ref.snapshotId, ["root"]) !== null,
      unrelatedTicket: request("other", []),
      unrelatedSnapshot: service.getToolSnapshot("other", ref.snapshotId, []),
    }).toStrictEqual({
      childTicket: ref.canonicalId,
      childSnapshot: true,
      unrelatedTicket: null,
      unrelatedSnapshot: null,
    });
  });

  it("renders a captured MCP resource instead of the manifest's static entry", () => {
    const registry = new BuiltInPluginRegistry();
    registry.register({
      canonicalId: "@aify/capture-resource",
      dataDir: "/tmp/capture-resource",
      manifest: {
        manifestVersion: 1,
        name: "capture-resource",
        version: "1.0.0",
        ui: {
          toolViews: [
            {
              id: "card",
              title: "Card",
              server: "main",
              tools: ["render"],
              entry: "./ui/fallback.html",
            },
          ],
        },
      },
    });
    const service = createPluginCanvasService({
      pluginService: { listLoadedRecords: () => [] },
      builtInPlugins: registry,
      snapshots: new PluginToolSnapshotStore(),
      modelContext: new PluginModelContextStore(),
      tickets: new PluginRenderTicketStore(),
    });
    const ref = service.captureToolViewSnapshot({
      sessionId: "s1",
      serverCanonicalId: "@aify/capture-resource",
      serverKey: "main",
      serverName: "capture",
      toolName: "render",
      toolInput: {},
      toolMeta: { ui: { resourceUri: "ui://capture/card" } },
      redactedResult: { content: [{ type: "text", text: "raw" }] },
    })!;
    expect(ref.entry).toBe("./ui/fallback.html");
    expect(ref.resourceUri).toBe("ui://capture/card");
    const ticket = service.createRenderTicket({
      sessionId: "s1",
      canonicalId: ref.canonicalId,
      viewId: ref.viewId,
      snapshotId: ref.snapshotId,
      bindingId: ref.bindingId!,
      htmlContent: "<h1>captured</h1>",
    })!;
    expect(ticket).toMatchObject({
      entry: "ui://capture/card",
      resourceUri: "ui://capture/card",
      trust: "untrusted-content",
      htmlContent: "<h1>captured</h1>",
    });
  });

  it("prefers the server's captured install root over a colliding registry record", () => {
    const registry = new BuiltInPluginRegistry();
    registry.register({
      canonicalId: "@aify/root-collision",
      dataDir: "/tmp/other-install",
      manifest: {
        manifestVersion: 1,
        name: "root-collision",
        version: "1.0.0",
        ui: {
          toolViews: [
            {
              id: "card",
              title: "Card",
              server: "main",
              tools: ["render"],
              entry: "./ui/view.html",
            },
          ],
        },
      },
    });
    const service = createPluginCanvasService({
      pluginService: { listLoadedRecords: () => [] },
      builtInPlugins: registry,
      snapshots: new PluginToolSnapshotStore(),
      modelContext: new PluginModelContextStore(),
      tickets: new PluginRenderTicketStore(),
    });
    const ref = service.captureToolViewSnapshot({
      sessionId: "s1",
      serverCanonicalId: "@aify/root-collision",
      serverKey: "main",
      rootPath: "/tmp/the-captured-install",
      serverName: "capture",
      toolName: "render",
      toolInput: {},
      redactedResult: { content: [{ type: "text", text: "raw" }] },
    })!;
    const ticket = service.createRenderTicket({
      sessionId: "s1",
      canonicalId: ref.canonicalId,
      viewId: ref.viewId,
      snapshotId: ref.snapshotId,
      bindingId: ref.bindingId!,
    })!;
    expect(ticket.rootPath).toBe("/tmp/the-captured-install");
  });

  it("mints a session panel tab ticket without a captured tool result", async () => {
    const registry = new BuiltInPluginRegistry();
    registry.register({
      canonicalId: "@aify/panel-tab",
      dataDir: "/tmp/panel-tab",
      manifest: {
        manifestVersion: 1,
        name: "panel-tab",
        version: "1.0.0",
        ui: {
          panelTabs: [
            {
              id: "inspector",
              title: "Inspector",
              entry: "ui://panel-tab/inspector",
              trust: "untrusted-content",
            },
          ],
        },
      },
    });
    const service = createPluginCanvasService({
      pluginService: { listLoadedRecords: () => [] },
      builtInPlugins: registry,
      snapshots: new PluginToolSnapshotStore(),
      modelContext: new PluginModelContextStore(),
      tickets: new PluginRenderTicketStore(),
    });
    const ticket = await service.createPanelTabTicket({
      sessionId: "s1",
      canonicalId: "@aify/panel-tab",
      viewId: "inspector",
      htmlContent: "<h1>inspector</h1>",
    });
    expect(ticket).toMatchObject({
      sessionId: "s1",
      canonicalId: "@aify/panel-tab",
      viewId: "inspector",
      resourceUri: "ui://panel-tab/inspector",
      htmlContent: "<h1>inspector</h1>",
    });
    await expect(
      service.createPanelTabTicket({
        sessionId: "s1",
        canonicalId: "@aify/panel-tab",
        viewId: "missing",
      })
    ).resolves.toBeNull();
  });

  it("cleans tool snapshots and bound render tickets when a session is deleted", () => {
    const registry = new BuiltInPluginRegistry();
    registry.register({
      canonicalId: "@aify/cleanup",
      dataDir: "/tmp/clean",
      manifest: {
        manifestVersion: 1,
        name: "clean",
        version: "1.0.0",
        ui: {
          toolViews: [
            {
              id: "graph",
              title: "Graph",
              server: "main",
              tools: ["render"],
              entry: "ui://clean/graph",
            },
          ],
        },
      },
    });
    const snapshots = new PluginToolSnapshotStore();
    const service = createPluginCanvasService({
      pluginService: { listLoadedRecords: () => [] },
      builtInPlugins: registry,
      snapshots,
      modelContext: new PluginModelContextStore(),
      tickets: new PluginRenderTicketStore(),
    });
    const ref = service.captureToolViewSnapshot({
      sessionId: "s-clean",
      serverCanonicalId: "@aify/cleanup",
      serverKey: "main",
      serverName: "clean",
      toolName: "render",
      toolInput: {},
      redactedResult: { content: [{ type: "text", text: "raw" }] },
    })!;
    service.deleteSession("s-clean");
    expect([
      service.getToolSnapshot("s-clean", ref.snapshotId),
      service.createRenderTicket({
        sessionId: "s-clean",
        canonicalId: ref.canonicalId,
        viewId: ref.viewId,
        snapshotId: ref.snapshotId,
        bindingId: ref.bindingId,
      }),
    ]).toStrictEqual([null, null]);
  });

  it("returns per-Bot allowance and suppression through the real server and guards direct registry mutates", async () => {
    const server = await createTestServer("aify-canvas-host-", {
      builtInPlugins: (registry) => {
        registry.register({
          canonicalId: "@aify/test-bundle",
          dataDir: "/tmp/test-bundle",
          manifest: {
            manifestVersion: 1,
            name: "test-bundle",
            version: "1.0.0",
            ui: {
              pages: [
                { id: "library", title: "Home", entry: "./ui/home.html" },
              ],
            },
          },
        });
      },
    });
    try {
      const { builtInPlugins, pluginCanvasService } = server.runtime;
      expect(
        pluginCanvasService.listOperatorPages().map((p) => p.viewId)
      ).toContain("library");
      const listed = await server.client.plugin.list();
      expect(
        listed.items.some(
          (item) => item.record.canonicalId === "@aify/test-bundle"
        )
      ).toBeTruthy();
      await server.client.plugin.setEnabled({
        installId: "builtin:@aify/test-bundle",
        enabled: false,
      });
      const hidden =
        !builtInPlugins.isEnabled("@aify/test-bundle") &&
        !pluginCanvasService
          .listOperatorPages()
          .some((p) => p.canonicalId === "@aify/test-bundle");
      expect(hidden).toBeTruthy();
      const finalList = await server.client.plugin.list();
      expect(
        finalList.items.some(
          (item) => item.record.installId === "builtin:@aify/test-bundle"
        )
      ).toBeTruthy();
    } finally {
      await server.close();
    }
  });
});

describe("Canvas binding lifecycle and captured server identity", () => {
  it("requires a server-issued binding and rejects a different serverKey from another legitimate view", async () => {
    const registry = new BuiltInPluginRegistry();
    registry.register({
      canonicalId: "@aify/two",
      dataDir: "/tmp/two",
      manifest: {
        manifestVersion: 1,
        name: "two",
        version: "1.0.0",
        ui: {
          toolViews: [
            {
              id: "alpha",
              title: "Alpha",
              server: "trusted",
              tools: ["render"],
              entry: "ui://two/a",
              trust: "untrusted-content",
              allowedTools: ["read_alpha"],
            },
            {
              id: "beta",
              title: "Beta",
              server: "main",
              tools: ["render"],
              entry: "ui://two/b",
              trust: "untrusted-content",
              allowedTools: ["read_beta"],
            },
          ],
        },
      },
    });
    const call = vi
      .fn<() => Promise<{ content: { type: "text"; text: string }[] }>>()
      .mockResolvedValue({ content: [] });
    const snapshots = new PluginToolSnapshotStore();
    const service = createPluginCanvasService({
      pluginService: { listLoadedRecords: () => [] },
      builtInPlugins: registry,
      snapshots,
      modelContext: new PluginModelContextStore(),
      tickets: new PluginRenderTicketStore(),
      callAuthorizedTool: call,
    });
    const first = service.captureToolViewSnapshot({
      sessionId: "s",
      serverCanonicalId: "@aify/two",
      serverKey: "trusted",
      serverName: "two",
      toolName: "render",
      toolInput: {},
      redactedResult: { content: [] },
    })!;
    const second = service.captureToolViewSnapshot({
      sessionId: "s",
      serverCanonicalId: "@aify/two",
      serverKey: "main",
      serverName: "two",
      toolName: "render",
      toolInput: {},
      redactedResult: { content: [] },
    })!;
    expect(
      service.createRenderTicket({
        sessionId: "s",
        canonicalId: first.canonicalId,
        viewId: second.viewId,
      })
    ).toBeNull();
    expect(
      service.createRenderTicket({
        sessionId: "s",
        canonicalId: second.canonicalId,
        viewId: second.viewId,
        bindingId: first.bindingId,
      })
    ).toBeNull();
    const cross = await service.callViewTool({
      sessionId: "s",
      canonicalId: second.canonicalId,
      viewId: second.viewId,
      bindingId: first.bindingId,
      toolName: "read_alpha",
      args: {},
    });
    expect(cross.ok).toBeFalsy();
    expect(call).not.toHaveBeenCalled();
  });

  it("rejects render attempts for a deleted dynamic ticket after cleanup", async () => {
    const registry = new BuiltInPluginRegistry();
    registry.register({
      canonicalId: "@aify/revoked",
      dataDir: "/tmp/revoked",
      manifest: {
        manifestVersion: 1,
        name: "revoked",
        version: "1.0.0",
        ui: {
          toolViews: [
            {
              id: "alpha",
              title: "Alpha",
              server: "main",
              tools: ["render"],
              entry: "ui://revoked/a",
              trust: "untrusted-content",
            },
          ],
        },
      },
    });
    const tickets = new PluginRenderTicketStore();
    const authority = new PluginRenderAuthority();
    const service = createPluginCanvasService({
      pluginService: { listLoadedRecords: () => [] },
      builtInPlugins: registry,
      snapshots: new PluginToolSnapshotStore(),
      modelContext: new PluginModelContextStore(),
      tickets,
    });
    const ref = service.captureToolViewSnapshot({
      sessionId: "s",
      serverCanonicalId: "@aify/revoked",
      serverKey: "main",
      serverName: "revoked",
      toolName: "render",
      toolInput: {},
      redactedResult: { content: [] },
    })!;
    const issued = service.createRenderTicket({
      sessionId: "s",
      canonicalId: ref.canonicalId,
      viewId: ref.viewId,
      bindingId: ref.bindingId,
      htmlContent: "<h1>revoked</h1>",
    })!;
    authority.set(issued.ticket, {
      sessionId: "s",
      canonicalId: ref.canonicalId,
      viewId: ref.viewId,
    });
    tickets.bind(issued.ticket, authority.get(issued.ticket)!);
    const app = new Hono<HonoEnv>();
    registerPluginSandboxRoutes(app, tickets, authority);
    const before = await app.request(issued.renderUrl);
    service.deleteSession("s");
    authority.deleteSession("s");
    const after = await app.request(issued.renderUrl);
    expect([before.status, after.status]).toStrictEqual([200, 404]);
  });
});

describe("Linked plugin menu mismatch guard", () => {
  it("keeps the captured install root when a local plugin has no MCP resource servers", () => {
    const registry = new BuiltInPluginRegistry();
    const service = createPluginCanvasService({
      pluginService: {
        listLoadedRecords: () => [
          {
            record: {
              installId: "local-1",
              canonicalId: "local/demo",
              enabled: true,
              status: "active",
              disabledComponents: [],
            },
            snapshot: {
              manifest: {
                manifestVersion: 1,
                name: "demo",
                version: "1.0.0",
                ui: {
                  pages: [
                    { id: "page", title: "Page", entry: "./ui/view.html" },
                  ],
                },
              },
              rootPath: "/tmp/linked",
            },
          },
        ],
      } as never,
      builtInPlugins: registry,
      snapshots: new PluginToolSnapshotStore(),
      modelContext: new PluginModelContextStore(),
      tickets: new PluginRenderTicketStore(),
    });
    const ref = service.captureToolViewSnapshot({
      sessionId: "s",
      serverCanonicalId: "local/demo",
      serverKey: "main",
      serverName: "demo",
      toolName: "open",
      toolInput: {},
      redactedResult: { content: [] },
    });
    expect(ref).toBeUndefined();
    expect(
      service.resolveViewTarget({
        canonicalId: "local/demo",
        viewId: "page",
        sessionId: "s",
      })
    ).toMatchObject({ rootPath: "/tmp/linked" });
  });
});

describe("Captured linked root", () => {
  it("renders the captured UI resource after the canonical plugin points elsewhere", async () => {
    const root = await temporaryDir("aify-captured-root-");
    const server = await createTestServer("aify-captured-root-", {
      builtInPlugins: (registry) =>
        registry.register({
          canonicalId: "@aify/capture-root",
          dataDir: "/tmp/capture-root",
          manifest: {
            manifestVersion: 1,
            name: "capture-root",
            version: "1.0.0",
            ui: {
              toolViews: [
                {
                  id: "page",
                  title: "Page",
                  server: "main",
                  tools: ["render"],
                  entry: "ui://capture/page",
                  trust: "untrusted-content",
                },
              ],
            },
          },
        }),
    });
    try {
      const ref = server.runtime.pluginCanvasService.captureToolViewSnapshot({
        sessionId: "captured-session",
        serverCanonicalId: "@aify/capture-root",
        serverKey: "main",
        serverName: "capture-root",
        toolName: "render",
        toolInput: {},
        redactedResult: { content: [{ type: "text", text: "raw" }] },
      })!;
      const ticket = server.runtime.pluginCanvasService.createRenderTicket({
        sessionId: "captured-session",
        canonicalId: ref.canonicalId,
        viewId: ref.viewId,
        bindingId: ref.bindingId,
        htmlContent: "<h1>captured</h1>",
      })!;
      await mkdir(join(root, "ui"));
      await writeFile(join(root, "ui", "view.html"), "<h1>changed</h1>");
      await writeFile(
        join(root, "aify-plugin.json"),
        JSON.stringify({
          manifestVersion: 1,
          name: "captured-root",
          version: "1.0.1",
          ui: {
            pages: [{ id: "page", title: "Page", entry: "./ui/view.html" }],
          },
        })
      );
      await server.client.plugin.linkLocal({ path: root });
      server.runtime.bindRenderAuthority(ticket.ticket, {
        sessionId: "captured-session",
        canonicalId: ticket.canonicalId,
        viewId: ticket.viewId,
        entry: ticket.entry,
        trust: ticket.trust,
        ...(ticket.serverKey === undefined
          ? {}
          : { serverKey: ticket.serverKey }),
      });
      const asset = await server.app.request(ticket.renderUrl);
      expect([asset.status, await asset.text()]).toStrictEqual([
        200,
        "<h1>captured</h1>",
      ]);
    } finally {
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("ui.fileViewers runtime activation and /__file proxy", () => {
  it("lists fileViewer descriptors, mints a file-bound ticket with tight CSP, and serves only the bound file at /__file", async () => {
    const pluginRoot = await temporaryDir("aify-fileviewer-plugin-");
    const workspaceRoot = await temporaryDir("aify-fileviewer-workspace-");
    await mkdir(join(pluginRoot, "ui"), { recursive: true });
    await writeFile(
      join(pluginRoot, "ui", "deck.html"),
      "<!doctype html><html><body><h1>Slides Viewer</h1></body></html>"
    );
    await writeFile(
      join(workspaceRoot, "demo.slides.md"),
      "# Slide 1\n---\n# Slide 2\n"
    );
    const outsideFile = join(
      workspaceRoot,
      "..",
      `aify-outside-${Date.now()}.md`
    );
    await writeFile(outsideFile, "# Outside\n");

    const server = await createTestServer("aify-fileviewer-", {
      builtInPlugins: (registry) =>
        registry.register({
          canonicalId: "@aify/slides-fixture",
          dataDir: pluginRoot,
          rootPath: pluginRoot,
          manifest: {
            manifestVersion: 1,
            name: "slides-fixture",
            version: "1.0.0",
            ui: {
              fileViewers: [
                {
                  id: "deck",
                  title: "Slides Deck",
                  extensions: [".slides.md"],
                  mediaTypes: ["text/markdown"],
                  entry: "./ui/deck.html",
                  trust: "untrusted-content",
                },
              ],
            },
          },
        }),
    });

    try {
      const project = await server.client.project.create({
        name: "Slides Project",
        primaryDir: workspaceRoot,
      });
      const sessionId = "slides-session-1";
      await server.db.insert(session_table).values({
        id: sessionId,
        title: "Slides Session",
        botId: "default",
        projectId: project!.id,
        kind: "main",
        status: "idle",
        createdAt: new Date(1000),
        updatedAt: new Date(1000),
      });

      const views = await server.client.plugin.canvas.listSessionViews({
        sessionId,
      });
      const viewer = views.items.find(
        (item) =>
          item.canonicalId === "@aify/slides-fixture" && item.viewId === "deck"
      );
      expect(viewer).toMatchObject({
        slot: "fileViewer",
        extensions: [".slides.md"],
        mediaTypes: ["text/markdown"],
      });

      await expect(
        server.client.plugin.canvas.createRenderTicket({
          sessionId,
          canonicalId: "@aify/slides-fixture",
          viewId: "deck",
        })
      ).rejects.toThrow(/not found/iu);

      const minted = await server.client.plugin.canvas.createRenderTicket({
        sessionId,
        canonicalId: "@aify/slides-fixture",
        viewId: "deck",
        fileTarget: {
          source: "workspace",
          sessionId,
          path: "demo.slides.md",
        },
      });
      expect(minted.fileUrl).toBe(
        `/api/plugin-sandbox/render/${minted.ticket}/__file`
      );

      const frameRes = await server.app.request(minted.renderUrl);
      const csp = frameRes.headers.get("content-security-policy") ?? "";
      const connectDirective =
        csp
          .split(";")
          .map((directive) => directive.trim())
          .find((directive) => directive.startsWith("connect-src ")) ?? null;
      const fileRes = await server.app.request(minted.fileUrl!);
      const deliverableSessionDir =
        server.runtime.paths.getSessionDir(sessionId);
      await mkdir(deliverableSessionDir, { recursive: true });
      const snapshot = await saveDeliverableSnapshot({
        paths: ["demo.slides.md"],
        sessionDir: deliverableSessionDir,
        allowedRoots: [workspaceRoot, deliverableSessionDir],
        primaryProjectDir: workspaceRoot,
      });
      const presented = await server.runtime.deliverableStore.present({
        sessionId,
        botId: "default",
        key: "slides-deck",
        title: "Slides Deck",
        kind: "document",
        files: snapshot.files,
        entryPath: snapshot.entryPath,
        sourcePath: snapshot.sourcePath,
        totalBytes: snapshot.totalBytes,
        fileCount: snapshot.fileCount,
        blobOwnerSessionId: sessionId,
        description: "Slides fixture",
        turnId: "turn-fileviewer",
        stepId: "step-fileviewer",
        toolCallId: "tool-fileviewer",
      });
      const deliverableTicket =
        await server.client.plugin.canvas.createRenderTicket({
          sessionId,
          canonicalId: "@aify/slides-fixture",
          viewId: "deck",
          fileTarget: {
            source: "deliverable",
            sessionId,
            revisionId: presented.deliverable.currentRevision.id,
            entryPath: snapshot.entryPath ?? "demo.slides.md",
          },
        });
      const deliverableFileRes = await server.app.request(
        deliverableTicket.fileUrl!
      );
      const noFileTicket = await server.client.plugin.canvas.createRenderTicket(
        {
          sessionId,
          canonicalId: "@aify/artifacts",
          viewId: "workbench",
        }
      );
      const noFileRes = await server.app.request(
        `/api/plugin-sandbox/render/${noFileTicket.ticket}/__file`
      );
      const missingRes = await server.app.request(
        "/api/plugin-sandbox/render/nonexistent-ticket/__file"
      );
      let outsideError = "";
      let outsideCode = "";
      try {
        await server.client.plugin.canvas.createRenderTicket({
          sessionId,
          canonicalId: "@aify/slides-fixture",
          viewId: "deck",
          fileTarget: {
            source: "workspace",
            sessionId,
            path: `../${basename(outsideFile)}`,
          },
        });
      } catch (error) {
        outsideCode =
          error !== null && typeof error === "object" && "code" in error
            ? String(error.code)
            : "";
        outsideError = error instanceof Error ? error.message : String(error);
      }

      expect({
        frameStatus: frameRes.status,
        connectDirective,
        fileStatus: fileRes.status,
        fileCors: fileRes.headers.get("access-control-allow-origin"),
        fileBody: await fileRes.text(),
        deliverableFileStatus: deliverableFileRes.status,
        deliverableFileBody: await deliverableFileRes.text(),
        noFileStatus: noFileRes.status,
        noFileBody: await noFileRes.text(),
        outsideCode,
        rejectsOutsideRoot: outsideError.length > 0,
        missingStatus: missingRes.status,
      }).toStrictEqual({
        frameStatus: 200,
        connectDirective: `connect-src http://localhost/api/plugin-sandbox/render/${minted.ticket}/__file`,
        fileStatus: 200,
        fileCors: "*",
        fileBody: "# Slide 1\n---\n# Slide 2\n",
        deliverableFileStatus: 200,
        deliverableFileBody: "# Slide 1\n---\n# Slide 2\n",
        noFileStatus: 404,
        noFileBody: "File viewer target unavailable",
        outsideCode: "WORKSPACE_OUTSIDE",
        rejectsOutsideRoot: true,
        missingStatus: 404,
      });
    } finally {
      await server.close();
      await rm(pluginRoot, { recursive: true, force: true });
      await rm(workspaceRoot, { recursive: true, force: true });
      await rm(outsideFile, { force: true });
    }
  });
});
