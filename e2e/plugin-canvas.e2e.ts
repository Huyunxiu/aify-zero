/**
 * Browser proof for a linked local Plugin View in the real product shell.
 * The provider and UI are real; only the fixture view is a minimal SEP-1865 app.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";

import { PROJECT_NAME, startStack } from "./harness";
import type { Stack } from "./harness";
import { openSidebarSection } from "./sidebar";

const HTML = `<!doctype html><html><head><meta charset="utf-8"/></head><body>
<div id="status">waiting</div><button id="message">Prefill</button>
<button id="context">Update context</button><button id="clear">Clear context</button>
<script>
window.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.jsonrpc !== "2.0") return;
  if (data.id === "init") {
    document.getElementById("status").textContent = "ready:" + data.result.protocolVersion;
    window.parent.postMessage({jsonrpc:"2.0",method:"ui/notifications/host-context-changed",params:{}}, "*");
  }
});
for (const [id, text] of [["message", "Change the chart title"], ["context", "chart title: live"]]) {
  document.getElementById(id).addEventListener("click", () => window.parent.postMessage({
    jsonrpc:"2.0",id:id,method:id === "message" ? "ui/message" : "ui/update-model-context",
    params:id === "message" ? {role:"user",content:{type:"text",text}} : {content:[{type:"text",text}]}
  }, "*"));
}
window.parent.postMessage({jsonrpc:"2.0",id:"init",method:"ui/initialize",params:{protocolVersion:"2026-01-26",appInfo:{name:"canvas-fixture",version:"1"}}}, "*");
</script></body></html>`;

test("canvas page uses the public API, sandbox frame, strict egress CSP and visible controls", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  let stack: Stack | undefined;
  let dir = "";
  let failed = false;
  try {
    dir = await mkdtemp(path.join(tmpdir(), "aify-e2e-canvas-"));
    await mkdir(path.join(dir, "ui"));
    await writeFile(
      path.join(dir, "aify-plugin.json"),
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
              csp: { connectDomains: ["https://cdn.example.com"] },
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
    await writeFile(path.join(dir, "ui", "view.html"), HTML);
    stack = await startStack({ scenario: "slow-answer" });
    const page = await browser.newPage();
    await page.goto(stack.loginUrl);
    await openSidebarSection(page, "Projects");
    await expect(
      page.getByRole("button", { name: "New project" })
    ).toBeVisible();
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByPlaceholder("My project").fill(PROJECT_NAME);
    await page
      .getByPlaceholder("/Users/me/code/my-project")
      .fill(stack.projectDir);
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page.getByText(PROJECT_NAME).first()).toBeVisible();
    await page.getByRole("button", { name: "Capabilities" }).click();
    await page.getByRole("button", { name: "Local link" }).click();
    await page.getByLabel("Directory path").fill(dir);
    await page.getByRole("button", { name: "Link directory" }).click();
    await expect(page).toHaveURL(/\/capabilities\/plugins\/[^/?#]+/u);
    await expect(
      page.getByRole("heading", { name: "Canvas E2E", level: 1 })
    ).toBeVisible();
    const response = await page.request.post(
      `${stack.apiUrl}/api/rpc/plugin/list`,
      {
        headers: { Authorization: `Bearer ${stack.token}` },
        data: { json: {} },
      }
    );
    expect(response.ok()).toBe(true);
    const list = (await response.json()) as {
      json: { items: { record: { installId: string; canonicalId: string } }[] };
    };
    const found = list.json.items.find((item) =>
      item.record.canonicalId.includes("canvas-e2e")
    );
    expect(found).toBeDefined();
    const ticketRes = await page.request.post(
      `${stack.apiUrl}/api/rpc/plugin/canvas/createRenderTicket`,
      {
        headers: {
          Authorization: `Bearer ${stack.token}`,
          "content-type": "application/json",
        },
        data: {
          json: { canonicalId: found!.record.canonicalId, viewId: "dashboard" },
        },
      }
    );
    expect(ticketRes.ok()).toBe(true);
    const ticket = (await ticketRes.json()) as { json: { renderUrl: string } };
    const render = await page.request.get(
      `${stack.apiUrl}${ticket.json.renderUrl}`
    );
    expect(render.status()).toBe(200);
    expect(render.headers()["content-security-policy"]).toContain(
      "sandbox allow-scripts"
    );
    expect(render.headers()["content-security-policy"]).toContain(
      "connect-src 'none'"
    );
    expect(render.headers()["content-security-policy"]).not.toContain(
      "allow-same-origin"
    );
    expect(render.headers()["content-security-policy"]).not.toContain(
      "cdn.example.com"
    );
    expect(render.headers()["x-content-type-options"]).toBe("nosniff");
    expect(render.headers()["cache-control"]).toBe("no-store");
    const root = await page.request.get(
      `${stack.apiUrl}/api/plugin-sandbox/render/${render.headers()["x-test-ticket"] ?? ""}`
    );
    void root;
    const link = page.getByRole("link", { name: "Canvas Dashboard" });
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(/\/plugin-pages\/.*\/dashboard$/u);
    const frame = page.locator("iframe[title='Canvas Dashboard']");
    await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    await expect(frame.contentFrame().locator("#status")).toHaveText(
      "ready:2026-01-26"
    );
    const probe = await frame
      .contentFrame()
      .locator("body")
      .evaluate(async () => {
        try {
          await fetch("data:text/plain,hi");
          return "network-allowed";
        } catch (error) {
          return error instanceof Error ? error.name : "network-blocked";
        }
      });
    expect(probe).toBe("TypeError");
    await page.getByRole("button", { name: "Capabilities" }).click();
    const toggle = page.getByRole("switch", { name: /Canvas E2E/u }).first();
    await expect(toggle).toBeVisible();
    await toggle.click();
    await expect(
      page.getByRole("link", { name: "Canvas Dashboard" })
    ).toHaveCount(0);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({ keep: failed });
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});
