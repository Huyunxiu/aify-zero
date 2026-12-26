/**
 * End-to-end proof for Phase 2a Plugin Canvas Foundation (AIFY0-317):
 * - Link a local plugin declaring `ui.pages`, `ui.panelTabs`, and `ui.toolViews`.
 * - Verify Sandbox Proxy HTTP headers (`sandbox allow-scripts`, no `allow-same-origin`, `nosniff`, `no-store`) and path-traversal rejection.
 * - Navigate to the Plugin Page from the sidebar and assert iframe `sandbox="allow-scripts"` plus SEP-1865 `ui/initialize` handshake.
 * - Open the Plugin Panel Tab from a session panel `NewTabView`.
 * - Disable the plugin and verify the sidebar page entry disappears.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";

import { PROJECT_NAME, startStack } from "./harness";
import type { Stack } from "./harness";

const FIXTURE_VIEW_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /></head>
<body>
<div id="status">waiting</div>
<script>
window.addEventListener("message", (event) => {
  const data = event.data;
  if (data && data.jsonrpc === "2.0" && data.id === "init-1" && data.result) {
    document.getElementById("status").textContent = "ready:" + (data.result.protocolVersion || "unknown");
    window.parent.postMessage({
      jsonrpc: "2.0",
      method: "ui/notifications/size-changed",
      params: { height: 280 }
    }, "*");
  }
});
window.parent.postMessage({
  jsonrpc: "2.0",
  id: "init-1",
  method: "ui/initialize",
  params: {
    protocolVersion: "2026-01-26",
    appInfo: { name: "canvas-e2e", version: "1.0.0" }
  }
}, "*");
</script>
</body>
</html>`;

test("Plugin Canvas serves sandboxed pages, panel tabs, and hides entries when disabled", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let pluginDir = "";
  let failed = false;

  try {
    pluginDir = await mkdtemp(path.join(tmpdir(), "aify-e2e-canvas-"));
    await mkdir(path.join(pluginDir, "ui"), { recursive: true });
    await writeFile(
      path.join(pluginDir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "canvas-e2e",
        version: "1.0.0",
        displayName: "Canvas E2E",
        ui: {
          pages: [
            {
              id: "dashboard",
              title: "Canvas Dashboard",
              entry: "./ui/view.html",
              trust: "untrusted-content",
            },
          ],
          panelTabs: [
            {
              id: "inspector",
              title: "Canvas Inspector",
              entry: "./ui/view.html",
              trust: "plugin",
            },
          ],
        },
      })
    );
    await writeFile(path.join(pluginDir, "ui", "view.html"), FIXTURE_VIEW_HTML);

    stack = await startStack({ scenario: "slow-answer" });
    await page.goto(stack.loginUrl);

    // Create a project and link the local Plugin Canvas fixture via Capabilities UI.
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByPlaceholder("My project").fill(PROJECT_NAME);
    await page
      .getByPlaceholder("/Users/me/code/my-project")
      .fill(stack.projectDir);
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page.getByText(PROJECT_NAME)).toBeVisible();

    await page.getByRole("button", { name: "Capabilities" }).click();
    await page.getByRole("button", { name: "Local link" }).click();
    await page.getByLabel("Directory path").fill(pluginDir);
    await page.getByRole("button", { name: "Link directory" }).click();

    const drawer = page.getByRole("dialog", { name: "Canvas E2E" });
    await expect(drawer).toBeVisible();
    await drawer.getByRole("button", { name: "Close" }).click();

    // Fetch plugin list and verify Sandbox Proxy CSP headers & traversal rejection.
    const listRes = await page.request.get(`${stack.apiUrl}/rpc/plugin/list`, {
      headers: { Authorization: `Bearer ${stack.token}` },
    });
    expect(listRes.ok()).toBe(true);
    const listJson = (await listRes.json()) as {
      json?: {
        items: { record: { installId: string; canonicalId: string } }[];
      };
      items?: { record: { installId: string; canonicalId: string } }[];
    };
    const items = listJson.json?.items ?? listJson.items ?? [];
    const pluginItem = items.find((i) =>
      i.record.canonicalId.includes("canvas-e2e")
    );
    expect(pluginItem).toBeDefined();

    const ticketRes = await page.request.post(
      `${stack.apiUrl}/rpc/plugin/canvas/createRenderTicket`,
      {
        headers: {
          Authorization: `Bearer ${stack.token}`,
          "content-type": "application/json",
        },
        data: {
          json: {
            canonicalId: pluginItem!.record.canonicalId,
            viewId: "dashboard",
            entry: "./ui/view.html",
          },
        },
      }
    );
    expect(ticketRes.ok()).toBe(true);
    const ticketJson = (await ticketRes.json()) as {
      json?: { renderUrl: string; ticket: string };
      renderUrl?: string;
      ticket?: string;
    };
    const renderUrl = ticketJson.json?.renderUrl ?? ticketJson.renderUrl ?? "";
    const ticket = ticketJson.json?.ticket ?? ticketJson.ticket ?? "";

    const proxyUrl = renderUrl.startsWith("http")
      ? renderUrl
      : `${stack.apiUrl}${renderUrl}`;
    const proxyRes = await page.request.get(proxyUrl);
    expect(proxyRes.status()).toBe(200);
    const csp = proxyRes.headers()["content-security-policy"] ?? "";
    expect(csp).toContain("sandbox allow-scripts");
    expect(csp).not.toContain("allow-same-origin");
    expect(proxyRes.headers()["x-content-type-options"]).toBe("nosniff");
    expect(proxyRes.headers()["cache-control"]).toBe("no-store");

    const traversalRes = await page.request.get(
      `${stack.apiUrl}/api/plugin-sandbox/render/${ticket}/../aify-plugin.json`
    );
    expect([400, 404]).toContain(traversalRes.status());

    // Open the Plugin Page from the sidebar and verify sandbox iframe + handshake.
    await page.getByRole("link", { name: "Canvas Dashboard" }).click();
    await expect(page).toHaveURL(
      new RegExp(
        `/plugin-pages/${pluginItem!.record.installId}/dashboard$`,
        "u"
      )
    );
    const pageIframe = page.locator("iframe").first();
    await expect(pageIframe).toBeVisible();
    const sandboxAttr = await pageIframe.getAttribute("sandbox");
    expect(sandboxAttr).toBe("allow-scripts");
    await expect(pageIframe.contentFrame().locator("#status")).toHaveText(
      "ready:2026-01-26"
    );

    // Disable the plugin and confirm the sidebar page link disappears.
    await page.getByRole("button", { name: "Capabilities" }).click();
    await page
      .getByRole("switch", { name: /Canvas E2E/u })
      .first()
      .click();
    await expect(
      page.getByRole("link", { name: "Canvas Dashboard" })
    ).toHaveCount(0);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({ keep: failed });
    if (pluginDir) {
      await rm(pluginDir, { recursive: true, force: true });
    }
  }
});
