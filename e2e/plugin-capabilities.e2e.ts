/**
 * End-to-end proof for Phase 1 Plugin Capabilities Page UI (AIFY0-313):
 * - Configure a static JSON Registry store and install a Plugin with `registryDependencies`.
 * - Edit flat config and Managed Secret on the plugin detail page (asserting zero plaintext echo).
 * - Confirm fail-closed guard hook toggle dialog in the Components tab.
 * - Preview atomic upgrade security diff and execute two-slot offline rollback.
 * - Verify Skills & MCP Servers four-origin attribution and managed MCP `direct` exposure toggle.
 * - Link a local directory (`local-link`), trigger manual reload, approve Workspace Trust, and uninstall with dependency cleanup.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";

import { PROJECT_NAME, startStack } from "./harness";
import type { Stack } from "./harness";
import { openSidebarSection } from "./sidebar";

type RegistryFixtureServer = {
  readonly url: string;
  setLatestVersion: (version: "1.0.0" | "1.1.0") => void;
  close: () => Promise<void>;
};

async function startStaticRegistryFixture(): Promise<RegistryFixtureServer> {
  let latestVersion: "1.0.0" | "1.1.0" = "1.0.0";

  const makePayload = () => ({
    namespace: "@e2e",
    items: [
      {
        name: "helper-skill",
        displayName: "Helper Skill",
        description: "Shared dependency skill for E2E.",
        kind: "skill",
        latestVersion: "1.0.0",
        versions: {
          "1.0.0": {
            files: {
              "./SKILL.md":
                "---\nname: helper-skill\ndescription: Shared helper skill.\n---\n# Helper\n",
            },
          },
        },
      },
      {
        name: "dep-pack",
        displayName: "Dep Pack",
        description: "Dependency plugin owned by Demo Suite.",
        kind: "plugin",
        latestVersion: "1.0.0",
        versions: {
          "1.0.0": {
            manifest: {
              manifestVersion: 1,
              name: "dep-pack",
              version: "1.0.0",
              displayName: "Dep Pack",
              description: "Dependency plugin owned by Demo Suite.",
              skills: "./skills",
            },
            files: {
              "./skills/dep-skill/SKILL.md":
                "---\nname: dep-skill\ndescription: Dependency skill.\n---\n# Dep\n",
            },
          },
        },
      },
      {
        name: "demo-suite",
        displayName: "Demo Suite",
        description: "E2E plugin with skill, MCP server, and guard hook.",
        kind: "plugin",
        latestVersion,
        versions: {
          "1.0.0": {
            registryDependencies: {
              "@e2e/helper-skill": "^1.0.0",
              "@e2e/dep-pack": "^1.0.0",
            },
            manifest: {
              manifestVersion: 1,
              name: "demo-suite",
              version: "1.0.0",
              displayName: "Demo Suite",
              description: "E2E plugin v1.0.0.",
              registryDependencies: {
                "@e2e/helper-skill": "^1.0.0",
                "@e2e/dep-pack": "^1.0.0",
              },
              skills: "./skills",
              mcp: {
                demo: {
                  type: "http",
                  url: "https://demo.example.com/mcp",
                  exposure: "direct",
                },
              },
              hooks: {
                PreToolUse: [
                  {
                    id: "demo-guard",
                    command: "node ./hooks/guard.mjs",
                    onError: "deny",
                  },
                ],
              },
              config: {
                apiBaseUrl: {
                  type: "string",
                  format: "url",
                  title: "API Base URL",
                  default: "https://api.example.com",
                },
                API_SECRET: {
                  type: "string",
                  secret: true,
                  required: true,
                  title: "API Secret",
                },
              },
            },
            files: {
              "./skills/demo-skill/SKILL.md":
                "---\nname: demo-skill\ndescription: Demo workflow skill.\n---\n# Demo\n",
              "./hooks/guard.mjs": "process.stdout.write('{}');\n",
            },
          },
          "1.1.0": {
            registryDependencies: {
              "@e2e/helper-skill": "^1.0.0",
              "@e2e/dep-pack": "^1.0.0",
            },
            manifest: {
              manifestVersion: 1,
              name: "demo-suite",
              version: "1.1.0",
              displayName: "Demo Suite",
              description: "E2E plugin v1.1.0 with updated MCP endpoint.",
              registryDependencies: {
                "@e2e/helper-skill": "^1.0.0",
                "@e2e/dep-pack": "^1.0.0",
              },
              skills: "./skills",
              mcp: {
                demo: {
                  type: "http",
                  url: "https://v2.demo.example.com/mcp",
                  exposure: "direct",
                },
              },
              hooks: {
                PreToolUse: [
                  {
                    id: "demo-guard",
                    command: "node ./hooks/guard.mjs",
                    onError: "deny",
                  },
                ],
              },
              config: {
                apiBaseUrl: {
                  type: "string",
                  format: "url",
                  title: "API Base URL",
                  default: "https://api.example.com",
                },
                API_SECRET: {
                  type: "string",
                  secret: true,
                  required: true,
                  title: "API Secret",
                },
              },
            },
            files: {
              "./skills/demo-skill/SKILL.md":
                "---\nname: demo-skill\ndescription: Demo workflow skill v1.1.\n---\n# Demo v1.1\n",
              "./hooks/guard.mjs": "process.stdout.write('{}');\n",
            },
          },
        },
      },
    ],
  });

  const server: Server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(makePayload()));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  return {
    url: `http://127.0.0.1:${port}/registry.json`,
    setLatestVersion: (v) => {
      latestVersion = v;
    },
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

test("Capabilities Page plugin store install, detail config/secrets, upgrade/rollback, local-link, trust, and uninstall", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let registry: RegistryFixtureServer | undefined;
  let localPluginDir = "";
  let failed = false;

  try {
    registry = await startStaticRegistryFixture();
    localPluginDir = await mkdtemp(path.join(tmpdir(), "aify-e2e-local-plug-"));
    await mkdir(path.join(localPluginDir, "skills", "dev-note"), {
      recursive: true,
    });
    await writeFile(
      path.join(localPluginDir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "dev-local",
        version: "0.1.0",
        displayName: "Dev Local",
      })
    );
    await writeFile(
      path.join(localPluginDir, "skills", "dev-note", "SKILL.md"),
      "---\nname: dev-note\ndescription: Local dev skill.\n---\n# Dev\n"
    );

    stack = await startStack({ scenario: "slow-answer" });

    // Seed `.aify-zero/plugins.json` inside the E2E project directory for Workspace Trust review.
    await mkdir(path.join(stack.projectDir, ".aify-zero"), { recursive: true });
    await writeFile(
      path.join(stack.projectDir, ".aify-zero", "plugins.json"),
      JSON.stringify({
        items: ["@e2e/demo-suite"],
        config: {
          "@e2e/demo-suite": {
            apiBaseUrl: "https://project.example.com",
          },
        },
      })
    );

    await page.goto(stack.loginUrl);
    await openSidebarSection(page, "Projects");
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();

    // Create the project so Workspace Trust banner activates on Capabilities Page.
    await openSidebarSection(page, "Projects");
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByPlaceholder("My project").fill(PROJECT_NAME);
    await page
      .getByPlaceholder("/Users/me/code/my-project")
      .fill(stack.projectDir);
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page.getByText(PROJECT_NAME)).toBeVisible();

    // Navigate to Capabilities Page (defaults to /capabilities/plugins).
    await page.getByRole("button", { name: "Capabilities" }).click();
    await expect(page).toHaveURL(/\/capabilities\/plugins$/u);

    // Theme & locale matrix through real Settings controls (no storage
    // shortcuts): light -> dark -> slate optical theme -> zh-CN -> back to en-US.
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Appearance" }).click();
    const appearanceSelect = async (rowTitle: string) => {
      const row = page
        .locator("[data-slot='item']")
        .filter({ hasText: rowTitle })
        .first();
      const combobox = row.getByRole("combobox");
      if ((await combobox.count()) > 0) {
        await combobox.first().click();
      } else {
        await row.locator("button").first().click();
      }
    };
    const pickOption = async (name: string) => {
      await page.getByRole("option", { name, exact: true }).click();
    };
    // Light mode through the Mode preference.
    await appearanceSelect("Mode preference");
    await pickOption("Light");
    await expect
      .poll(() => page.evaluate(() => document.documentElement.className))
      .toContain("light");
    // Dark mode.
    await appearanceSelect("Mode preference");
    await pickOption("Dark");
    await expect
      .poll(() => page.evaluate(() => document.documentElement.className))
      .toContain("dark");
    // Optical theme (Slate) sets data-theme and locks the dark mode.
    await appearanceSelect("Theme");
    await pickOption("Slate");
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.dataset.theme ?? "")
      )
      .toBe("slate");
    // Return to the default System theme and Light mode preference.
    await appearanceSelect("Theme");
    await pickOption("System");
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.dataset.theme ?? "")
      )
      .toBe("");
    await appearanceSelect("Mode preference");
    await pickOption("Light");
    // Language switch en-US -> zh-CN -> en-US through the General settings control.
    await page.getByRole("button", { name: "General" }).click();
    const settingsDialog = page.getByRole("dialog");
    await settingsDialog.getByRole("combobox").first().click();
    await page.getByRole("option", { name: "中文" }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByRole("button", { name: "能力" })).toBeVisible();
    await settingsDialog.getByRole("combobox").first().click();
    await page.getByRole("option", { name: "English" }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en-US");
    // Close the Settings overlay through its back-to-app control; the app shell
    // sits behind the modal and is inert until this closes.
    await settingsDialog.getByRole("button", { name: "Back to app" }).click();
    await expect(settingsDialog).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Capabilities" })
    ).toBeVisible();
    await page.getByRole("button", { name: "Capabilities" }).click();
    await expect(page).toHaveURL(/\/capabilities\/plugins$/u);

    // 1. Add static JSON registry store and install Demo Suite with dependency.
    await page.getByRole("button", { name: "Store" }).click();
    await page.getByRole("tab", { name: /Sources/u }).click();
    await page.getByLabel("Namespace").fill("@e2e");
    await page.getByLabel("Name", { exact: true }).fill("E2E Store");
    await page.getByLabel("URL or Path").fill(registry.url);
    await page.getByRole("button", { name: "Add source" }).click();
    await expect(page.getByText("E2E Store")).toBeVisible();

    await page.getByRole("tab", { name: "Browse" }).click();
    await page.getByRole("combobox").click();
    await page.getByRole("option", { name: /E2E Store/u }).click();
    const storeDialog = page.getByRole("dialog", { name: "Plugin Store" });
    await storeDialog
      .getByRole("radio", { name: "Plugins", exact: true })
      .click();
    await expect(
      storeDialog.getByText("Demo Suite", { exact: true })
    ).toBeVisible();
    await expect(
      storeDialog.getByText("@e2e/demo-suite", { exact: true })
    ).toBeVisible();
    await storeDialog
      .getByRole("textbox", { name: "Search registries…" })
      .fill("demo-suite");
    await expect(
      storeDialog.getByText("Dep Pack", { exact: true })
    ).toHaveCount(0);
    await storeDialog
      .getByRole("button", { name: "Install", exact: true })
      .click();

    // Unified install confirmation sheet shows dependency DAG + guard hook + required key.
    await expect(page.getByText("@e2e/helper-skill")).toBeVisible();
    await expect(page.getByText("onError: deny")).toBeVisible();
    await expect(page.getByText("API_SECRET")).toBeVisible();
    await page.getByRole("button", { name: "Confirm install" }).click();

    // 2. The detail page opens automatically: save encrypted Managed Secret and verify no plaintext echo.
    await expect(page).toHaveURL(/\/capabilities\/plugins\/[^/?#]+/u);
    const secretPlaintext = "e2e-top-secret-token-987654";
    await expect(
      page.getByRole("heading", { name: "Demo Suite", level: 1 })
    ).toBeVisible();
    await expect(
      page.getByText("Managed Secrets", { exact: true })
    ).toBeVisible();
    await page.getByRole("button", { name: "Configure", exact: true }).click();
    await page.getByLabel("API Secret").fill(secretPlaintext);
    await expect(page.locator("body")).not.toContainText(secretPlaintext);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Encrypted", { exact: true })).toBeVisible();
    await expect(page.locator("body")).not.toContainText(secretPlaintext);

    // 3. Disabling a fail-closed guard hook triggers AlertDialog confirmation.
    await page.getByRole("switch", { name: /demo-guard/u }).click();
    await expect(
      page.getByText("Disable fail-closed guard hook?").first()
    ).toBeVisible();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Cancel" })
      .click();

    // 4. Diagnostics: upgrade to v1.1.0 with security diff preview, then roll back offline.
    registry.setLatestVersion("1.1.0");
    await page
      .locator("#plugin-diagnostics")
      .getByRole("button", { name: "Upgrade", exact: true })
      .click();
    const upgradeDialog = page.getByRole("dialog", {
      name: /Upgrade Demo Suite/u,
    });
    await upgradeDialog.getByLabel("Target version (optional)").fill("1.1.0");
    await upgradeDialog.getByRole("button", { name: "Preview diff" }).click();
    await expect(
      upgradeDialog.getByText("v1.0.0 → v1.1.0").first()
    ).toBeVisible();
    await expect(
      upgradeDialog.getByText("https://v2.demo.example.com/mcp")
    ).toBeVisible();
    await upgradeDialog.getByRole("button", { name: "Apply upgrade" }).click();
    await expect(upgradeDialog).toHaveCount(0);
    await expect(page.getByText("v1.1.0").first()).toBeVisible();

    await page
      .locator("#plugin-diagnostics")
      .getByRole("button", { name: "Roll back to v1.0.0" })
      .click();
    await expect(page.getByText("v1.0.0").first()).toBeVisible();

    // Return to the list before checking Skills, MCP Servers, local-link, and Workspace Trust.
    await page.getByRole("button", { name: "Capabilities" }).click();
    await expect(page).toHaveURL(/\/capabilities\/plugins$/u);

    // 5. Link local directory and trigger manual reload.
    await page.getByRole("button", { name: "Local link" }).click();
    await page.getByLabel("Directory path").fill(localPluginDir);
    await page.getByRole("button", { name: "Link directory" }).click();
    // Linking opens the new plugin's detail page automatically.
    await expect(page).toHaveURL(/\/capabilities\/plugins\/[^/?#]+/u);
    await expect(
      page.getByRole("heading", { name: "Dev Local", level: 1 })
    ).toBeVisible();
    await expect(page.getByText("Local link").first()).toBeVisible();
    // Trigger the manual reload before returning to the list.
    await page.getByRole("button", { name: "Reload now" }).click();
    await expect(
      page.getByText("Active", { exact: true }).first()
    ).toBeVisible();
    await page.getByRole("button", { name: "Capabilities" }).click();
    await expect(page).toHaveURL(/\/capabilities\/plugins$/u);

    // Origin filter: Registry shows helper-skill only, Plugin shows Demo Suite.
    const originFilters = page.getByRole("radiogroup").nth(1);
    await originFilters.getByRole("radio", { name: /^Registry/u }).click();
    await expect(page.getByText("helper-skill").first()).toBeVisible();
    await expect(page.getByText("Demo Suite")).toHaveCount(0);
    await expect(page.getByText("Dep Pack")).toHaveCount(0);
    await originFilters.getByRole("radio", { name: /^Plugin/u }).click();
    await expect(page.getByText("Demo Suite").first()).toBeVisible();
    await originFilters.getByRole("radio", { name: /^All/u }).click();

    // 6. Review Workspace Trust banner & approve with URL override highlighted.
    await page.getByRole("button", { name: "Review trust" }).click();
    const trustDialog = page.getByRole("dialog", { name: /Workspace Trust/u });
    await expect(trustDialog.getByText("URL field")).toBeVisible();
    await trustDialog.getByRole("button", { name: "Trust workspace" }).click();
    await expect(trustDialog).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Review trust" })
    ).toHaveCount(0);

    // 7. Upgrade checks on Skills & MCP Servers tabs (four-origin + direct exposure toggle).
    await page.getByRole("radio", { name: "Skills", exact: true }).click();
    await expect(page).toHaveURL(/\/capabilities\/skills$/u);
    await expect(page.getByText("demo-skill").first()).toBeVisible();
    await expect(page.getByText("From Demo Suite").first()).toBeVisible();

    await page.getByRole("radio", { name: "MCP Servers", exact: true }).click();
    await expect(page).toHaveURL(/\/capabilities\/mcp$/u);
    await page.getByRole("radio", { name: "Card", exact: true }).click();
    await expect(
      page.locator("article").filter({ hasText: "demo-suite-demo" }).first()
    ).toBeVisible();
    await page.getByRole("radio", { name: "List", exact: true }).click();
    const directSwitch = page.getByRole("switch", {
      name: "Expose demo-suite-demo directly to the model",
    });
    await expect(directSwitch).toBeVisible();
    await directSwitch.click();
    await expect(directSwitch).toBeChecked();

    // 8. Return to Plugins and uninstall Demo Suite with pre-checked dependency cleanup.
    await page.getByRole("radio", { name: "Plugins", exact: true }).click();
    await expect(page).toHaveURL(/\/capabilities\/plugins$/u);
    await page
      .getByRole("button", { name: /Demo Suite Plugin v1\.0\.0/u })
      .click();
    await expect(page).toHaveURL(/\/capabilities\/plugins\/[^/?#]+/u);
    await page.getByRole("button", { name: "Uninstall", exact: true }).click();
    const uninstallDialog = page.getByRole("dialog", {
      name: /Uninstall Demo Suite/u,
    });
    await expect(
      uninstallDialog.getByText("Remove unused dependencies")
    ).toBeVisible();
    await expect(
      uninstallDialog.getByRole("checkbox", { name: /@e2e\/dep-pack/u })
    ).toBeChecked();
    await uninstallDialog
      .getByRole("button", { name: "Uninstall", exact: true })
      .click();
    await expect(page).toHaveURL(/\/capabilities\/plugins$/u);
    await expect(uninstallDialog).toHaveCount(0);
    await expect(page.getByText("Demo Suite")).toHaveCount(0);
    await expect(page.getByText("Dep Pack")).toHaveCount(0);
    await expect(page.getByText("helper-skill")).toHaveCount(0);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({ keep: failed });
    await registry?.close();
    if (localPluginDir) {
      await rm(localPluginDir, { recursive: true, force: true });
    }
  }
});
