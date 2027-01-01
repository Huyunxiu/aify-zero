/**
 * External Open in Files View, Review View, and Outputs with the desktop bridge.
 *
 * The case gives the page a deterministic macOS desktop bridge before its scripts
 * run, then drives the real stack: tree context menus, the split button, per-type
 * preferences across a reload, executable restrictions, and lazy Deliverable
 * materialization through `deliverable.prepareLocalOpen`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { PROJECT_NAME, startStack } from "./harness";
import type { Stack } from "./harness";
import { openSidebarSection } from "./sidebar";

const COMPOSER_NAME = "What would you like to know?";

type BridgeCall = {
  readonly method: "listOpenApps" | "openPathWithApp" | "showItemInFolder";
  readonly arg: unknown;
};

type OpenCall = {
  readonly targetPath: string;
  readonly appId?: string;
};

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

async function installDesktopBridge(page: Page): Promise<void> {
  await page.addInitScript("globalThis.__name = (fn) => fn;");
  await page.addInitScript(
    ({ png, slowFilename }) => {
      const makeApp = (
        id: string,
        name: string,
        isDefault = false,
        category: "primary" | "other" = "primary"
      ) => ({ id, name, iconDataUrl: png, isDefault, category });
      const discoveryFor = (query: { kind: string; filename: string }) => {
        if (query.kind === "directory") {
          return {
            apps: [
              makeApp("com.apple.finder", "Finder", true),
              makeApp("com.microsoft.VSCode", "Visual Studio Code"),
            ],
            canOpenDefault: true,
            executableRestricted: false,
            preferenceKey: "directory",
          };
        }
        if (query.filename.endsWith(".dmg")) {
          return {
            apps: [],
            canOpenDefault: false,
            executableRestricted: true,
            preferenceKey: "ext:.dmg",
          };
        }
        if (query.filename.endsWith(".ts")) {
          return {
            apps: [
              makeApp("com.apple.dt.Xcode", "Xcode", true),
              makeApp("com.microsoft.VSCode", "Visual Studio Code"),
              makeApp("dev.zed.Zed", "Zed"),
              makeApp("com.barebones.bbedit", "BBEdit", false, "other"),
            ],
            canOpenDefault: true,
            executableRestricted: false,
            preferenceKey: "ext:.ts",
          };
        }
        if (query.filename.endsWith(".md")) {
          return {
            apps: [
              makeApp("com.apple.dt.Xcode", "Xcode", true),
              makeApp("com.microsoft.VSCode", "Visual Studio Code"),
            ],
            canOpenDefault: true,
            executableRestricted: false,
            preferenceKey: "ext:.md",
          };
        }
        return {
          apps: [
            makeApp("com.apple.dt.Xcode", "Xcode", true),
            makeApp("com.microsoft.VSCode", "Visual Studio Code"),
          ],
          canOpenDefault: true,
          executableRestricted: false,
          preferenceKey: "ext:.csv",
        };
      };
      const calls: BridgeCall[] = [];
      Object.defineProperty(window, "aifyDesktop", {
        configurable: true,
        value: {
          platform: "darwin",
          useServer: () => Promise.resolve(""),
          getServerStatus: () => ({
            state: "ready",
            origin: "http://127.0.0.1:18086",
          }),
          onServerStatus: () => 1,
          offServerStatus: () => undefined,
          listOpenApps: (query: {
            kind: string;
            filename: string;
            mediaType?: string;
          }) => {
            calls.push({ method: "listOpenApps", arg: query });
            const waitMs = query.filename === slowFilename ? 350 : 0;
            return new Promise((resolve) => {
              setTimeout(() => resolve(discoveryFor(query)), waitMs);
            });
          },
          openPathWithApp: (input: { targetPath: string; appId?: string }) => {
            calls.push({ method: "openPathWithApp", arg: input });
            return Promise.resolve();
          },
          showItemInFolder: (targetPath: string) => {
            calls.push({ method: "showItemInFolder", arg: targetPath });
            return Promise.resolve();
          },
        },
      });
      Object.defineProperty(window, "__aifyExternalOpenCalls", {
        configurable: true,
        value: calls,
      });
    },
    { png: TINY_PNG, slowFilename: "slow.ts" }
  );
}

async function createProjectAndSession(
  page: Page,
  stack: Stack
): Promise<void> {
  await page.goto(stack.loginUrl);
  await openSidebarSection(page, "Projects");
  await expect(page.getByText("No projects", { exact: true })).toBeVisible();

  await openSidebarSection(page, "Projects");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByPlaceholder("My project").fill(PROJECT_NAME);
  await page
    .getByPlaceholder("/Users/me/code/my-project")
    .fill(stack.projectDir);
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByText(PROJECT_NAME)).toBeVisible();

  await page.getByText(PROJECT_NAME).first().hover();
  await page
    .getByRole("button", { name: "New session in this project" })
    .click();
}

async function bridgeCalls(page: Page): Promise<BridgeCall[]> {
  return await page.evaluate(() => {
    const holder = window as unknown as {
      __aifyExternalOpenCalls?: BridgeCall[];
    };
    return holder.__aifyExternalOpenCalls ?? [];
  });
}

async function openCalls(page: Page): Promise<OpenCall[]> {
  const calls = await bridgeCalls(page);
  return calls
    .filter((call) => call.method === "openPathWithApp")
    .map((call) => call.arg as OpenCall);
}

async function revealCalls(page: Page): Promise<string[]> {
  const calls = await bridgeCalls(page);
  return calls
    .filter((call) => call.method === "showItemInFolder")
    .map((call) => call.arg as string);
}

async function openCallCount(page: Page): Promise<number> {
  const calls = await openCalls(page);
  return calls.length;
}

async function lastOpenCall(page: Page): Promise<OpenCall | undefined> {
  const calls = await openCalls(page);
  return calls.at(-1);
}

async function lastOpenTarget(page: Page): Promise<string | undefined> {
  const last = await lastOpenCall(page);
  return last?.targetPath;
}

async function lastOpenAppId(page: Page): Promise<string | undefined> {
  const last = await lastOpenCall(page);
  return last?.appId;
}

async function lastReveal(page: Page): Promise<string | undefined> {
  const calls = await revealCalls(page);
  return calls.at(-1);
}

function panelOf(page: Page): Locator {
  return page.locator('[data-part="session-panel"]:visible').first();
}

async function openPanelView(
  page: Page,
  label: "Files" | "Changes" | "Outputs"
): Promise<Locator> {
  if (
    (await page.locator('[data-part="session-panel"]:visible').count()) === 0
  ) {
    await page.getByLabel("Files", { exact: true }).click();
  }
  const panel = panelOf(page);
  const existingTab = panel
    .getByRole("tab", { name: new RegExp(`^${label}`, "u") })
    .first();
  if (await existingTab.isVisible().catch(() => false)) {
    await existingTab.click();
    return panel;
  }
  const directButton = panel
    .getByRole("button", { name: label, exact: true })
    .first();
  try {
    await expect(directButton).toBeVisible({ timeout: 4000 });
    await directButton.click();
    return panel;
  } catch {
    // The active tab is a file preview; open a fresh tab for the view.
  }
  const addTab = panel.getByRole("button", { name: "Add a tab" }).first();
  await expect(addTab).toBeVisible({ timeout: 8000 });
  await addTab.click();
  const viewButton = panel
    .getByRole("button", { name: label, exact: true })
    .first();
  await expect(viewButton).toBeVisible({ timeout: 8000 });
  await viewButton.click();
  return panel;
}

function splitButton(scope: Page | Locator): Locator {
  return scope.locator('[data-part="external-open-button"]:visible').first();
}

function primaryButton(scope: Page | Locator): Locator {
  return splitButton(scope).locator("button").first();
}

function triggerButton(scope: Page | Locator): Locator {
  return splitButton(scope).getByRole("button", {
    name: "Choose app to open",
  });
}

function visibleMenu(page: Page): Locator {
  return page.locator('[data-part="menu"]:visible').last();
}

async function activeElementSummary(page: Page): Promise<{
  readonly role: string | null;
  readonly text: string;
}> {
  return await page.evaluate(() => {
    let active = document.activeElement as HTMLElement | null;
    while (active?.shadowRoot?.activeElement) {
      active = active.shadowRoot.activeElement as HTMLElement;
    }
    return {
      role: active?.getAttribute("role") ?? null,
      text: (active?.textContent ?? "").trim().slice(0, 80),
    };
  });
}

async function activeRole(page: Page): Promise<string | null> {
  const summary = await activeElementSummary(page);
  return summary.role;
}

async function activeText(page: Page): Promise<string> {
  const summary = await activeElementSummary(page);
  return summary.text;
}

async function menuTop(page: Page): Promise<number> {
  const layout = await menuLayout(page);
  return layout.top;
}

async function menuLayout(page: Page): Promise<{
  readonly bottom: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly viewportHeight: number;
  readonly viewportWidth: number;
}> {
  return await visibleMenu(page).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      bottom: rect.bottom,
      height: rect.height,
      left: rect.left,
      right: rect.right,
      top: rect.top,
      viewportHeight: window.innerHeight,
      viewportWidth: window.innerWidth,
    };
  });
}

test("Files View and Review View expose external open split buttons, tree context menus, preferences, and executable guards", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack({ scenario: "edit-then-answer" });
    writeFileSync(
      join(stack.projectDir, "app.ts"),
      "export const answer = 42;\n",
      "utf-8"
    );
    writeFileSync(
      join(stack.projectDir, "slow.ts"),
      "export const slow = true;\n",
      "utf-8"
    );
    writeFileSync(
      join(stack.projectDir, "installer.dmg"),
      "not a real disk image\n",
      "utf-8"
    );
    mkdirSync(join(stack.projectDir, "src"), { recursive: true });
    writeFileSync(
      join(stack.projectDir, "src", "helper.ts"),
      "export const helper = 1;\n",
      "utf-8"
    );
    await installDesktopBridge(page);

    await createProjectAndSession(page, stack);
    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
    await composer.click();
    await page.keyboard.type("Update the second line in notes.md");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("The second line is updated.")).toBeVisible();

    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    const panel = await openPanelView(page, "Files");
    await expect(splitButton(panel)).toBeVisible({ timeout: 15_000 });

    // Smart header target: no selected file -> workspace root directory.
    await expect(primaryButton(panel)).toHaveAttribute(
      "aria-label",
      "Open with Finder",
      { timeout: 10_000 }
    );
    await primaryButton(panel).click();
    await expect
      .poll(async () => await lastOpenTarget(page))
      .toBe(stack.projectDir);
    const rootOpen = await lastOpenCall(page);
    expect(rootOpen?.appId).toBe("com.apple.finder");

    // Selecting a file switches the header target and prefers source editors.
    await panel.getByRole("treeitem", { name: /app\.ts/u }).click();
    await expect(primaryButton(panel)).toHaveAttribute(
      "aria-label",
      "Open with Xcode",
      { timeout: 10_000 }
    );
    await triggerButton(panel).click();
    const dropdown = visibleMenu(page);
    await expect(dropdown).toBeVisible();
    await expect(dropdown).toContainText("Other apps");
    await expect(dropdown).toContainText("Show in Finder");
    expect(await dropdown.textContent()).not.toMatch(/IINA|QuickTime|VLC/u);
    await dropdown
      .getByRole("menuitem", { name: /Visual Studio Code/u })
      .click();
    await expect
      .poll(async () => await lastOpenCall(page))
      .toMatchObject({
        appId: "com.microsoft.VSCode",
        targetPath: join(stack.projectDir, "app.ts"),
      });
    await expect(primaryButton(panel)).toHaveAttribute(
      "aria-label",
      "Open with Visual Studio Code"
    );
    expect(
      await page.evaluate(() => localStorage.getItem("external-open-app-prefs"))
    ).toContain('"ext:.ts":"com.microsoft.VSCode"');

    // Preference survives a real reload.
    await page.reload();
    await expect(page.getByText("The second line is updated.")).toBeVisible();
    const reloadedPanel = await openPanelView(page, "Files");
    await reloadedPanel.getByRole("treeitem", { name: /app\.ts/u }).click();
    await expect(primaryButton(reloadedPanel)).toHaveAttribute(
      "aria-label",
      "Open with Visual Studio Code",
      { timeout: 15_000 }
    );

    // Restricted executable: dropdown renders the blocked label without a crash.
    await reloadedPanel
      .getByRole("treeitem", { name: /installer\.dmg/u })
      .click();
    await expect(primaryButton(reloadedPanel)).toHaveAttribute(
      "aria-label",
      "Show in Finder",
      { timeout: 10_000 }
    );
    const errorsBefore = pageErrors.length;
    await triggerButton(reloadedPanel).click();
    const restrictedMenu = visibleMenu(page);
    await expect(restrictedMenu).toBeVisible();
    await expect(restrictedMenu).toContainText(
      "Executables cannot run directly"
    );
    await expect(
      restrictedMenu.getByRole("menuitem", { name: /Show in Finder/u })
    ).toBeVisible();
    expect(pageErrors.slice(errorsBefore)).toStrictEqual([]);
    await page.keyboard.press("Escape");
    await expect(restrictedMenu).toBeHidden();

    // Tree context menu: inside viewport, keyboard focus and navigation, Escape close.
    await reloadedPanel
      .getByRole("treeitem", { name: /app\.ts/u })
      .click({ button: "right" });
    const contextMenu = visibleMenu(page);
    await expect(contextMenu).toBeVisible();
    await expect(contextMenu).toContainText("Xcode");
    const layout = await menuLayout(page);
    expect(layout.left).toBeGreaterThanOrEqual(8);
    expect(layout.top).toBeGreaterThanOrEqual(8);
    expect(layout.right).toBeLessThanOrEqual(layout.viewportWidth - 8);
    expect(layout.bottom).toBeLessThanOrEqual(layout.viewportHeight - 8);
    const initialFocus = await activeElementSummary(page);
    expect(initialFocus.role).toBe("menuitem");
    expect(initialFocus.text).toContain("Xcode");
    await page.keyboard.press("ArrowDown");
    await expect
      .poll(async () => await activeText(page))
      .toContain("Visual Studio Code");
    await page.keyboard.press("End");
    const endFocusText = await activeText(page);
    expect(endFocusText).toContain("Show in Finder");
    await page.keyboard.press("Escape");
    await expect(contextMenu).toBeHidden();
    await expect.poll(async () => await activeRole(page)).toBe("treeitem");

    // Directory context menu reveals that exact node.
    await reloadedPanel
      .getByRole("treeitem", { name: /src\/?$/u })
      .click({ button: "right" });
    const dirMenu = visibleMenu(page);
    await expect(dirMenu).toBeVisible();
    await expect(dirMenu).toContainText("Finder");
    await dirMenu.getByRole("menuitem", { name: /Show in Finder/u }).click();
    await expect
      .poll(async () => await lastReveal(page))
      .toBe(join(stack.projectDir, "src"));

    // Cold async discovery near the bottom edge stays clamped after apps arrive.
    await page.setViewportSize({ width: 900, height: 420 });
    await reloadedPanel
      .getByRole("treeitem", { name: /slow\.ts/u })
      .click({ button: "right" });
    const slowMenu = visibleMenu(page);
    await expect(slowMenu).toBeVisible();
    await expect(slowMenu).toContainText("Visual Studio Code", {
      timeout: 10_000,
    });
    await expect
      .poll(async () => await menuTop(page))
      .toBeGreaterThanOrEqual(8);
    const coldLayout = await menuLayout(page);
    expect(coldLayout.left).toBeGreaterThanOrEqual(8);
    expect(coldLayout.right).toBeLessThanOrEqual(coldLayout.viewportWidth - 8);
    expect(coldLayout.bottom).toBeLessThanOrEqual(
      coldLayout.viewportHeight - 8
    );
    await page.keyboard.press("Escape");
    await expect(slowMenu).toBeHidden();
    await page.setViewportSize({ width: 1280, height: 720 });

    // Review View smart header and context menu on the changed file.
    const reviewPanel = await openPanelView(page, "Changes");
    await expect(
      reviewPanel.getByRole("tabpanel", { name: /Changes/u })
    ).toBeVisible();
    const review = page.getByRole("tabpanel", { name: /Changes/u });
    await expect(
      review.getByRole("treeitem", { name: /notes\.md/u })
    ).toBeVisible({ timeout: 20_000 });
    await review.getByRole("treeitem", { name: /notes\.md/u }).click();
    await expect(primaryButton(panelOf(page))).toHaveAttribute(
      "aria-label",
      "Open with Xcode",
      { timeout: 10_000 }
    );
    await review.getByRole("treeitem", { name: /notes\.md/u }).click({
      button: "right",
    });
    const reviewMenu = visibleMenu(page);
    await expect(reviewMenu).toBeVisible();
    const reviewLayout = await menuLayout(page);
    expect(reviewLayout.left).toBeGreaterThanOrEqual(8);
    expect(reviewLayout.top).toBeGreaterThanOrEqual(8);
    expect(reviewLayout.right).toBeLessThanOrEqual(
      reviewLayout.viewportWidth - 8
    );
    expect(reviewLayout.bottom).toBeLessThanOrEqual(
      reviewLayout.viewportHeight - 8
    );
    await reviewMenu.getByRole("menuitem", { name: /Show in Finder/u }).click();
    await expect
      .poll(async () => await lastReveal(page))
      .toBe(join(stack.projectDir, "notes.md"));
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("Outputs Deliverable external open materializes lazily through prepareLocalOpen", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack({ scenario: "artifacts-and-deliverables" });
    writeFileSync(
      join(stack.projectDir, "sales.csv"),
      "region,revenue\nNorth,1200\nSouth,950\n",
      "utf-8"
    );
    writeFileSync(
      join(stack.projectDir, "briefing.mp3"),
      Buffer.from("fffb9000000000000000000000000000", "hex")
    );
    writeFileSync(
      join(stack.projectDir, "report.html"),
      "<!doctype html><html><body><h1>Static Q4 Report</h1></body></html>",
      "utf-8"
    );
    await installDesktopBridge(page);

    await createProjectAndSession(page, stack);
    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
    await composer.click();
    await page.keyboard.type("Create static outputs");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("Static outputs are ready.")).toBeVisible();

    const prepareRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("prepareLocalOpen")) {
        prepareRequests.push(request.postData() ?? "");
      }
    });

    await openPanelView(page, "Outputs");
    const outputsPanel = page.getByRole("tabpanel", { name: /Outputs/u });
    await expect(outputsPanel).toBeVisible();
    await outputsPanel.getByRole("button", { name: /Sales CSV/u }).click();
    const detail = page.locator('[data-part="deliverable-detail"]:visible');
    await expect(detail).toBeVisible();
    await expect(primaryButton(detail)).toHaveAttribute(
      "aria-label",
      "Open with Xcode",
      { timeout: 10_000 }
    );
    expect(prepareRequests).toHaveLength(0);

    await primaryButton(detail).click();
    await expect.poll(async () => await openCallCount(page)).toBe(1);
    expect(prepareRequests).toHaveLength(1);
    expect(prepareRequests[0]).toMatch(/"deliverableId":"[^"]+"/u);
    expect(prepareRequests[0]).toMatch(/"revisionId":"[^"]+"/u);
    const opened = await lastOpenCall(page);
    expect(opened?.targetPath).toMatch(
      /\/artifacts\/open\/[^/]+\/sales\.csv$/u
    );
    expect(opened?.appId).toBe("com.apple.dt.Xcode");

    await triggerButton(detail).click();
    const menu = visibleMenu(page);
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: /Visual Studio Code/u }).click();
    await expect
      .poll(async () => await lastOpenAppId(page))
      .toBe("com.microsoft.VSCode");
    expect(prepareRequests).toHaveLength(2);
    const secondTarget = await lastOpenTarget(page);
    expect(secondTarget).toMatch(/\/artifacts\/open\/[^/]+\/sales\.csv$/u);
    expect(
      await page.evaluate(() => localStorage.getItem("external-open-app-prefs"))
    ).toContain('"ext:.csv":"com.microsoft.VSCode"');
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});
