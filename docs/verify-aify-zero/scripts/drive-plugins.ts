/**
 * Drive the Capabilities Page Plugin Center (AIFY0-313, acceptance point ④) as one
 * repeatable browser pass and write proof under
 * `.e2e/verify/evidence/<stamp>-plugin-capabilities/`.
 *
 * Usage:
 *   vp exec tsx docs/verify-aify-zero/scripts/drive-plugins.ts
 *
 * The driver starts its own real stack (`slow-answer` fake provider, real API, Vite
 * web), serves a static JSON Registry from a local HTTP fixture, and walks the Slice 7
 * journey: theme + locale matrix through real Settings controls, Store custom source,
 * unified install confirmation, masked encrypted Managed Secret (no plaintext echo),
 * fail-closed guard confirmation, upgrade security diff, two-slot offline rollback,
 * local-link + Reload now, origin filter, Workspace Trust approval, Skills/MCP
 * attribution, managed MCP direct exposure, and uninstall with dependency cleanup.
 *
 * Only the final state of each step is written to `results.json`. A failed step exits
 * non-zero and names the step and the failed assertion.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { postRpc, startStack } from "../../../e2e/harness";
import type { Stack } from "../../../e2e/harness";
import { openSidebarSection } from "../../../e2e/sidebar";
import { configurePlaywrightEnv } from "../../../scripts/playwright-env.js";

configurePlaywrightEnv();
const { chromium, expect } = await import("@playwright/test");

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const PROJECT_NAME = "E2E project";
const SECRET_PLAINTEXT = "e2e-top-secret-token-987654";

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

type StepResult = {
  readonly status: "PASS" | "FAIL";
  readonly note: string;
};

const results: Record<string, StepResult> = {};
const log: string[] = [];
const startedAt = Date.now();

const record = (message: string): void => {
  const line = `+${((Date.now() - startedAt) / 1000).toFixed(1).padStart(7)}s  ${message}`;
  log.push(line);
  console.log(line);
};

/** Run one named step; a throw marks that step FAIL and stops the pass. */
const step = async <T>(
  name: string,
  run: () => Promise<T>,
  note: (value: T) => string
): Promise<T> => {
  record(`STEP ${name}`);
  const value = await run();
  results[name] = { status: "PASS", note: note(value) };
  record(`  PASS ${note(value)}`);
  return value;
};

const main = async (): Promise<number> => {
  let stack: Stack | undefined;
  let registry: RegistryFixtureServer | undefined;
  let localPluginDir = "";
  const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
  const evidenceDir = path.join(
    REPO_ROOT,
    ".e2e",
    "verify",
    "evidence",
    `${stamp}-plugin-capabilities`
  );
  await mkdir(evidenceDir, { recursive: true });

  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let page:
    | Awaited<
        ReturnType<Awaited<ReturnType<typeof chromium.launch>>["newPage"]>
      >
    | undefined;
  const shots: string[] = [];
  try {
    registry = await startStaticRegistryFixture();
    localPluginDir = await mkdtemp(
      path.join(tmpdir(), "aify-verify-drive-plugins-")
    );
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
    record(`[drive] stack api=${stack.apiUrl} project=${stack.projectDir}`);
    record(`[drive] evidence=${evidenceDir}`);

    browser = await chromium.launch();
    const context = await browser.newContext({
      locale: "en-US",
      viewport: { width: 1280, height: 900 },
    });
    page = await context.newPage();
    page.setDefaultTimeout(20_000);
    const consoleErrors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") {
        consoleErrors.push(message.text());
      }
    });
    page.on("pageerror", (error) => {
      consoleErrors.push(String(error));
    });
    const p = page;
    const shot = async (name: string): Promise<void> => {
      await p.screenshot({ path: path.join(evidenceDir, `${name}.png`) });
      shots.push(name);
      record(`shot ${name}.png`);
    };

    await p.goto(stack.loginUrl);
    await openSidebarSection(p, "Projects");
    await expect(p.getByText("No projects", { exact: true })).toBeVisible();
    await p.getByRole("button", { name: "New project" }).click();
    await p.getByPlaceholder("My project").fill(PROJECT_NAME);
    await p
      .getByPlaceholder("/Users/me/code/my-project")
      .fill(stack.projectDir);
    await p.getByRole("button", { name: "Create project" }).click();
    await expect(p.getByText(PROJECT_NAME).first()).toBeVisible();
    await p.getByRole("button", { name: "Capabilities" }).click();
    await expect(p).toHaveURL(/\/capabilities\/plugins$/u);
    await shot("01-capabilities-plugins");

    await step(
      "theme-locale",
      async () => {
        await p.getByRole("button", { name: "Settings" }).click();
        await p.getByRole("button", { name: "Appearance" }).click();
        const appearanceSelect = async (rowTitle: string): Promise<void> => {
          const row = p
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
        const pick = async (name: string): Promise<void> => {
          await p.getByRole("option", { name, exact: true }).click();
        };
        await appearanceSelect("Mode preference");
        await pick("Dark");
        await expect
          .poll(() => p.evaluate(() => document.documentElement.className))
          .toContain("dark");
        await appearanceSelect("Theme");
        await pick("Slate");
        await expect
          .poll(() =>
            p.evaluate(() => document.documentElement.dataset.theme ?? "")
          )
          .toBe("slate");
        await appearanceSelect("Theme");
        await pick("System");
        await appearanceSelect("Mode preference");
        await pick("Light");
        await expect
          .poll(() => p.evaluate(() => document.documentElement.className))
          .toContain("light");
        await p.getByRole("button", { name: "General" }).click();
        const settingsDialog = p.getByRole("dialog");
        await settingsDialog.getByRole("combobox").first().click();
        await p.getByRole("option", { name: "中文" }).click();
        await expect(p.locator("html")).toHaveAttribute("lang", "zh-CN");
        await expect(p.getByRole("button", { name: "能力" })).toBeVisible();
        await settingsDialog.getByRole("combobox").first().click();
        await p.getByRole("option", { name: "English" }).click();
        await expect(p.locator("html")).toHaveAttribute("lang", "en-US");
        await settingsDialog
          .getByRole("button", { name: "Back to app" })
          .click();
        await expect(settingsDialog).toHaveCount(0);
        await p.getByRole("button", { name: "Capabilities" }).click();
        await expect(p).toHaveURL(/\/capabilities\/plugins$/u);
        return { theme: "system/slate", locale: "en-US/zh-CN" };
      },
      (value) =>
        `dark + slate + light + zh-CN/en-US switched (${value.theme}, ${value.locale})`
    );

    await step(
      "store-source",
      async () => {
        await p.getByRole("button", { name: "Store" }).click();
        await p.getByRole("tab", { name: /Sources/u }).click();
        await p.getByLabel("Namespace").fill("@e2e");
        await p.getByLabel("Name", { exact: true }).fill("E2E Store");
        await p.getByLabel("URL or Path").fill(registry!.url);
        await p.getByRole("button", { name: "Add source" }).click();
        await expect(p.getByText("E2E Store")).toBeVisible();
        await p.getByRole("tab", { name: "Browse" }).click();
        await p.getByRole("combobox").click();
        await p.getByRole("option", { name: /E2E Store/u }).click();
        const storeDialog = p.getByRole("dialog", { name: "Plugin Store" });
        await storeDialog
          .getByRole("radio", { name: "Plugins", exact: true })
          .click();
        await storeDialog
          .getByRole("textbox", { name: "Search registries…" })
          .fill("demo-suite");
        await expect(
          storeDialog.getByText("Demo Suite", { exact: true })
        ).toBeVisible();
        await expect(
          storeDialog.getByText("Dep Pack", { exact: true })
        ).toHaveCount(0);
        await shot("02-store-browse");
        await storeDialog
          .getByRole("button", { name: "Install", exact: true })
          .click();
        await expect(p.getByText("@e2e/helper-skill")).toBeVisible();
        await expect(p.getByText("onError: deny")).toBeVisible();
        await expect(p.getByText("API_SECRET")).toBeVisible();
        await shot("03-install-confirm");
        await p.getByRole("button", { name: "Confirm install" }).click();
        return { store: "E2E Store", item: "@e2e/demo-suite" };
      },
      (value) =>
        `custom source ${value.store}; plan shows helper-skill dep, onError:deny hook, API_SECRET`
    );

    let drawer: ReturnType<typeof p.getByRole>;
    await step(
      "encrypted-secret",
      async () => {
        drawer = p.getByRole("dialog", { name: "Demo Suite" });
        await expect(drawer.getByText("Managed Secrets")).toBeVisible();
        await drawer
          .getByRole("button", { name: "Configure", exact: true })
          .click();
        await drawer.getByLabel("API Secret").fill(SECRET_PLAINTEXT);
        await expect(drawer).not.toContainText(SECRET_PLAINTEXT);
        await drawer.getByRole("button", { name: "Save", exact: true }).click();
        await expect(drawer.getByText("Encrypted")).toBeVisible();
        await expect(p.locator("body")).not.toContainText(SECRET_PLAINTEXT);
        const listed = await postRpc(stack!, "plugin/list", {});
        const items =
          (
            listed.json as {
              json?: {
                items?: {
                  record: { canonicalId: string; installId: string };
                }[];
              };
            }
          ).json?.items ?? [];
        const demo = items.find(
          (it) => it.record.canonicalId === "@e2e/demo-suite"
        );
        expect(demo).toBeDefined();
        if (demo === undefined) {
          throw new Error("installed @e2e/demo-suite was not listed");
        }
        const config = await postRpc(stack!, "plugin/getConfig", {
          installId: demo.record.installId,
          scope: "operator",
        });
        const serialized = JSON.stringify(config.json);
        expect(serialized.includes(SECRET_PLAINTEXT)).toBe(false);
        expect(serialized).toMatch(/secretStatus/);
        await shot("04-secret-encrypted");
        return { plaintextInDom: false, plaintextInConfig: false };
      },
      () => "password input, Encrypted badge, no plaintext in DOM or getConfig"
    );

    await step(
      "guard-confirm",
      async () => {
        await drawer.getByRole("tab", { name: /Components/u }).click();
        await drawer.getByRole("switch", { name: /demo-guard/u }).click();
        await expect(
          p.getByText("Disable fail-closed guard hook?").first()
        ).toBeVisible();
        await shot("05-guard-confirm-dialog");
        await p
          .getByRole("alertdialog")
          .getByRole("button", { name: "Cancel" })
          .click();
        const overview = await postRpc(stack!, "plugin/list", {});
        const overviewItems =
          (
            overview.json as {
              json?: {
                items?: {
                  record: { canonicalId: string };
                  hooks: { hookKey: string; disabled: boolean }[];
                }[];
              };
            }
          ).json?.items ?? [];
        const overviewDemo = overviewItems.find(
          (it) => it.record.canonicalId === "@e2e/demo-suite"
        );
        expect(
          overviewDemo?.hooks.find((h) => h.hookKey === "hook:demo-guard")
            ?.disabled
        ).toBe(false);
        return { confirmDialog: true, disabledAfterCancel: false };
      },
      () => "guard switch opened AlertDialog; Cancel left hook enabled"
    );

    await step(
      "upgrade-rollback",
      async () => {
        registry!.setLatestVersion("1.1.0");
        await drawer.getByRole("tab", { name: /Diagnostics/u }).click();
        await drawer
          .getByRole("tabpanel", { name: "Diagnostics & Rollback" })
          .getByRole("button", { name: "Upgrade", exact: true })
          .click();
        const upgradeDialog = p.getByRole("dialog", {
          name: /Upgrade Demo Suite/u,
        });
        await upgradeDialog
          .getByLabel("Target version (optional)")
          .fill("1.1.0");
        await upgradeDialog
          .getByRole("button", { name: "Preview diff" })
          .click();
        await expect(
          upgradeDialog.getByText("v1.0.0 → v1.1.0").first()
        ).toBeVisible();
        await expect(
          upgradeDialog.getByText("https://v2.demo.example.com/mcp")
        ).toBeVisible();
        await shot("06-upgrade-diff");
        await upgradeDialog
          .getByRole("button", { name: "Apply upgrade" })
          .click();
        await expect(upgradeDialog).toHaveCount(0);
        await expect(p.getByText("v1.1.0").first()).toBeVisible();
        await shot("07-upgraded");
        await drawer
          .getByRole("button", { name: "Roll back to v1.0.0" })
          .click();
        await expect(p.getByText("v1.0.0").first()).toBeVisible();
        await shot("08-rolled-back");
        return { diff: "v1.0.0 → v1.1.0", rolledBack: "v1.0.0" };
      },
      (value) =>
        `previewed ${value.diff} with new MCP URL; applied; rolled back to ${value.rolledBack}`
    );

    await step(
      "local-link-reload",
      async () => {
        await drawer.getByRole("button", { name: "Close" }).click();
        await expect(drawer).toHaveCount(0);
        await p.getByRole("button", { name: "Local link" }).click();
        await p.getByLabel("Directory path").fill(localPluginDir);
        await p.getByRole("button", { name: "Link directory" }).click();
        const localDrawer = p.getByRole("dialog", { name: "Dev Local" });
        await expect(localDrawer).toBeVisible();
        await expect(localDrawer.getByText("Local / Dev")).toBeVisible();
        await localDrawer.getByRole("button", { name: "Reload now" }).click();
        await expect(localDrawer.getByText("Active")).toBeVisible();
        await shot("09-local-link-reload");
        await localDrawer.getByRole("button", { name: "Close" }).click();
        await expect(localDrawer).toHaveCount(0);
        return { linked: "Dev Local", reload: "active" };
      },
      () =>
        "Local link opened Drawer with Local/Dev badge; Reload now kept it Active"
    );

    await step(
      "origin-filter",
      async () => {
        const originFilters = p.getByRole("radiogroup").nth(1);
        await originFilters.getByRole("radio", { name: /^Registry/u }).click();
        await expect(p.getByText("helper-skill").first()).toBeVisible();
        // The previous step's "Saved" toast can still carry the Demo Suite secret
        // message; assert on the Plugin list rows, not arbitrary body text.
        await expect(
          p.getByRole("button", { name: /Demo Suite Plugin/u })
        ).toHaveCount(0);
        await originFilters.getByRole("radio", { name: /^Plugin/u }).click();
        await expect(
          p.getByRole("button", { name: /Demo Suite Plugin/u })
        ).toBeVisible();
        await expect(
          p.getByRole("button", { name: /helper-skill Registry/u })
        ).toHaveCount(0);
        await originFilters.getByRole("radio", { name: /^All/u }).click();
        await shot("10-origin-filter");
        return { registryOnly: "helper-skill", plugin: "Demo Suite" };
      },
      () => "Registry shows helper-skill only; Plugin shows Demo Suite"
    );

    await step(
      "workspace-trust",
      async () => {
        await p.getByRole("button", { name: "Review trust" }).click();
        const trustDialog = p.getByRole("dialog", { name: /Workspace Trust/u });
        await expect(trustDialog.getByText("URL field")).toBeVisible();
        await shot("11-trust-dialog");
        await trustDialog
          .getByRole("button", { name: "Trust workspace" })
          .click();
        await expect(trustDialog).toHaveCount(0);
        await expect(
          p.getByRole("button", { name: "Review trust" })
        ).toHaveCount(0);
        return { approved: true, urlOverrideHighlighted: true };
      },
      () => "Workspace Trust highlighted URL override and approved; banner gone"
    );

    await step(
      "skills-mcp-attribution",
      async () => {
        await p.getByRole("radio", { name: "Skills", exact: true }).click();
        await expect(p).toHaveURL(/\/capabilities\/skills$/u);
        await expect(p.getByText("demo-skill").first()).toBeVisible();
        await expect(p.getByText("From Demo Suite").first()).toBeVisible();
        await shot("12-skills");
        await p
          .getByRole("radio", { name: "MCP Servers", exact: true })
          .click();
        await expect(p).toHaveURL(/\/capabilities\/mcp$/u);
        const directSwitch = p.getByRole("switch", { name: /demo/u }).first();
        await expect(directSwitch).toBeVisible();
        await directSwitch.click();
        await expect(directSwitch).toBeChecked();
        const settings = await postRpc(stack!, "setting/get", {});
        const ids =
          (
            settings.json as {
              json?: { directExposureMcpIds?: string[] };
            }
          ).json?.directExposureMcpIds ?? [];
        expect(ids.some((id) => id.includes(":demo"))).toBe(true);
        await shot("13-mcp-direct");
        return { skill: "demo-skill From Demo Suite", directIds: ids.length };
      },
      (value) =>
        `Skill ${value.skill}; direct exposure persisted (${value.directIds} id)`
    );

    await step(
      "uninstall-cleanup",
      async () => {
        await p.getByRole("radio", { name: "Plugins", exact: true }).click();
        await expect(p).toHaveURL(/\/capabilities\/plugins$/u);
        await p
          .getByRole("button", { name: /Demo Suite Plugin v1\.0\.0/u })
          .click();
        await p
          .getByRole("dialog", { name: "Demo Suite" })
          .getByRole("button", { name: "Uninstall", exact: true })
          .click();
        const uninstallDialog = p.getByRole("dialog", {
          name: /Uninstall Demo Suite/u,
        });
        await expect(
          uninstallDialog.getByText("Remove unused dependencies")
        ).toBeVisible();
        await expect(
          uninstallDialog.getByRole("checkbox", { name: /@e2e\/dep-pack/u })
        ).toBeChecked();
        await shot("14-uninstall-cleanup");
        await uninstallDialog
          .getByRole("button", { name: "Uninstall", exact: true })
          .click();
        await expect(uninstallDialog).toHaveCount(0);
        // Toasts still carry the old names; assert on the actual Plugin list rows.
        await expect(
          p.getByRole("button", { name: /Demo Suite Plugin/u })
        ).toHaveCount(0);
        await expect(
          p.getByRole("button", { name: /Dep Pack Plugin/u })
        ).toHaveCount(0);
        await expect(
          p.getByRole("button", { name: /helper-skill Registry/u })
        ).toHaveCount(0);
        await expect(
          p.getByRole("button", { name: /Dev Local Plugin/u })
        ).toBeVisible();
        const after = await postRpc(stack!, "plugin/list", {});
        const remaining = (
          (
            after.json as {
              json?: { items?: { record: { canonicalId: string } }[] };
            }
          ).json?.items ?? []
        ).map((it) => it.record.canonicalId);
        expect(remaining).not.toContain("@e2e/demo-suite");
        expect(remaining).not.toContain("@e2e/dep-pack");
        expect(remaining).not.toContain("@e2e/helper-skill");
        return {
          removed: ["@e2e/demo-suite", "@e2e/dep-pack", "@e2e/helper-skill"],
        };
      },
      () =>
        "orphan dependency pre-checked and uninstalled; all three removed from ledger"
    );

    record(
      `console errors: ${consoleErrors.length === 0 ? "none" : consoleErrors.join(" | ")}`
    );
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    record(`FAIL ${message}`);
    results.__pass__ = { status: "FAIL", note: message };
    try {
      if (page !== undefined) {
        await page.screenshot({
          path: path.join(evidenceDir, "99-failure.png"),
        });
        shots.push("99-failure");
      }
    } catch {
      // Keep the original failure as the reported one.
    }
    return 1;
  } finally {
    await browser?.close();
    await stack?.stop({ keep: true });
    await registry?.close();
    if (localPluginDir) {
      await rm(localPluginDir, { recursive: true, force: true });
    }
    const footer = {
      evidenceDir,
      shots,
      steps: results,
    };
    await writeFile(
      path.join(evidenceDir, "results.json"),
      `${JSON.stringify(footer, null, 2)}\n`
    );
    await writeFile(path.join(evidenceDir, "drive.log"), `${log.join("\n")}\n`);
  }
};

const exitCode = await main();
process.exit(exitCode);
