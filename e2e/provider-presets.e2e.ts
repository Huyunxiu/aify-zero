import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { postRpc, startStack } from "./harness";
import type { Stack } from "./harness";

interface SavedProvider {
  readonly baseURL: string;
  readonly name: string;
  readonly protocol: string;
}

async function savedProviders(stack: Stack): Promise<SavedProvider[]> {
  const response = await postRpc(stack, "setting/get", {});
  const snapshot = response.json as {
    json?: { providers?: SavedProvider[] };
  };
  return snapshot.json?.providers ?? [];
}

async function openProviderSettings(
  page: Page,
  loginUrl: string
): Promise<void> {
  await page.goto(loginUrl);
  await expect(page.getByText("New Session", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Providers" }).click();
  await expect(page).toHaveURL(/\/settings\/provider$/u);
}

async function pickPreset(page: Page, name: string): Promise<void> {
  await page.getByRole("combobox", { name: /^Preset:/u }).click();
  await page.getByRole("option", { name, exact: true }).click();
}

async function pickPresetByURL(
  page: Page,
  url: string,
  name: string
): Promise<void> {
  await page.getByRole("combobox", { name: /^Preset:/u }).click();
  await page.getByPlaceholder("Pick a provider").fill(url);
  const option = page.getByRole("option", { name, exact: true });
  await expect(option).toBeVisible();
  await option.click();
}

test("presets give default protocols and API URLs while every protocol stays selectable", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();
    await openProviderSettings(page, stack.loginUrl);
    const name = page.getByPlaceholder("e.g. OpenRouter");
    const url = page.getByPlaceholder("https://api.example.com/v1");

    await page.getByRole("button", { name: "Add provider" }).click();
    await pickPreset(page, "Anthropic");
    await expect(name).toHaveValue("Anthropic");
    await expect(url).toHaveValue("https://api.anthropic.com/v1");
    await expect(
      page.getByRole("radio", { name: "Anthropic", exact: true })
    ).toBeChecked();
    await expect(
      page.getByRole("radio", { name: "Gemini", exact: true })
    ).toBeVisible();
    await page.getByRole("button", { name: "Save without models" }).click();

    await page.getByRole("button", { name: "Add provider" }).click();
    await pickPreset(page, "Google Gemini");
    await expect(name).toHaveValue("Google Gemini");
    await expect(url).toHaveValue(
      "https://generativelanguage.googleapis.com/v1beta"
    );
    await expect(
      page.getByRole("radio", { name: "Gemini", exact: true })
    ).toBeChecked();
    await expect(
      page.getByRole("radio", { name: "Anthropic", exact: true })
    ).toBeVisible();
    await page.getByRole("button", { name: "Save without models" }).click();

    await page.getByRole("button", { name: "Add provider" }).click();
    await pickPresetByURL(page, "deepseek.com/anthropic", "DeepSeek");
    await expect(name).toHaveValue("DeepSeek");
    await expect(url).toHaveValue("https://api.deepseek.com");
    await expect(
      page.getByRole("radio", { name: "Chat Completions", exact: true })
    ).toBeChecked();
    await page.getByRole("radio", { name: "Anthropic", exact: true }).click();
    await expect(url).toHaveValue("https://api.deepseek.com/anthropic/v1");
    await expect(page.getByText("/messages", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();

    await expect
      .poll(async () => {
        const providers = await savedProviders(stack!);
        return providers.map((provider) => ({
          name: provider.name,
          protocol: provider.protocol,
          baseURL: provider.baseURL,
        }));
      })
      .toEqual(
        expect.arrayContaining([
          {
            name: "Anthropic",
            protocol: "messages",
            baseURL: "https://api.anthropic.com/v1",
          },
          {
            name: "Google Gemini",
            protocol: "interactions",
            baseURL: "https://generativelanguage.googleapis.com/v1beta",
          },
        ])
      );
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("a preset allows a protocol without a default URL", async ({ page }) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();
    await openProviderSettings(page, stack.loginUrl);

    await page.getByRole("button", { name: "Add provider" }).click();
    await pickPreset(page, "OpenCode Go");
    const url = page.getByPlaceholder("https://api.example.com/v1");
    await expect(url).toHaveValue("https://opencode.ai/zen/go/v1");
    await expect(
      page.getByRole("radio", { name: "Chat Completions", exact: true })
    ).toBeChecked();

    await page.getByRole("radio", { name: "Anthropic", exact: true }).click();
    await expect(url).toHaveValue("https://opencode.ai/zen/go/v1");
    const noDefaultHint = page.getByText(
      "This protocol has no preset default. Check the API URL.",
      { exact: true }
    );
    await expect(noDefaultHint).toBeVisible();
    await page
      .getByRole("radio", { name: "Chat Completions", exact: true })
      .click();
    await expect(noDefaultHint).toHaveCount(0);
    await page.getByRole("radio", { name: "Anthropic", exact: true }).click();
    await expect(noDefaultHint).toBeVisible();
    await expect(url).toHaveValue("https://opencode.ai/zen/go/v1");
    await page.getByRole("button", { name: "Save without models" }).click();

    await expect
      .poll(async () => {
        const providers = await savedProviders(stack!);
        const saved = providers.find(
          (provider) => provider.name === "OpenCode Go"
        );
        return {
          protocol: saved?.protocol,
          baseURL: saved?.baseURL,
        };
      })
      .toEqual({
        protocol: "messages",
        baseURL: "https://opencode.ai/zen/go/v1",
      });
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("editing a preset provider changes its default URL with its protocol", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();
    await openProviderSettings(page, stack.loginUrl);

    await page.getByRole("button", { name: "Add provider" }).click();
    await pickPreset(page, "DeepSeek");
    await page.getByRole("button", { name: "Save without models" }).click();
    await page.getByRole("button", { name: "DeepSeek", exact: true }).click();

    const dialog = page.getByRole("dialog");
    const url = dialog.getByPlaceholder("https://api.example.com/v1");
    await expect(url).toHaveValue("https://api.deepseek.com");
    await expect(
      dialog.getByRole("radio", { name: "Gemini", exact: true })
    ).toBeVisible();
    await expect(
      dialog.getByText("Every model under this provider uses this protocol.", {
        exact: true,
      })
    ).toBeVisible();

    await dialog.getByRole("radio", { name: "Anthropic", exact: true }).click();
    await expect(url).toHaveValue("https://api.deepseek.com/anthropic/v1");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "DeepSeek", exact: true })
    ).toContainText("Anthropic");

    await expect
      .poll(async () => {
        const providers = await savedProviders(stack!);
        const saved = providers.find(
          (provider) => provider.name === "DeepSeek"
        );
        return {
          protocol: saved?.protocol,
          baseURL: saved?.baseURL,
        };
      })
      .toEqual({
        protocol: "messages",
        baseURL: "https://api.deepseek.com/anthropic/v1",
      });

    await page.getByRole("button", { name: "DeepSeek", exact: true }).click();
    const customDialog = page.getByRole("dialog");
    const customURL = customDialog.getByPlaceholder(
      "https://api.example.com/v1"
    );
    await expect(
      customDialog.getByRole("radio", { name: "Anthropic", exact: true })
    ).toBeChecked();
    await expect(
      customDialog.getByRole("radio", { name: "Gemini", exact: true })
    ).toBeVisible();
    await customDialog
      .getByRole("radio", { name: "Gemini", exact: true })
      .click();
    await expect(customURL).toHaveValue(
      "https://api.deepseek.com/anthropic/v1"
    );
    await expect(
      customDialog.getByText(
        "This protocol has no preset default. Check the API URL.",
        { exact: true }
      )
    ).toBeVisible();
    await customURL.fill("https://proxy.example.com/v1");
    await customDialog
      .getByRole("radio", { name: "Chat Completions", exact: true })
      .click();
    await expect(customURL).toHaveValue("https://proxy.example.com/v1");
    await expect(
      customDialog.getByText("/chat/completions", { exact: true })
    ).toBeVisible();
    await customDialog
      .getByRole("button", { name: "Save", exact: true })
      .click();

    await expect
      .poll(async () => {
        const providers = await savedProviders(stack!);
        const saved = providers.find(
          (provider) => provider.name === "DeepSeek"
        );
        return {
          protocol: saved?.protocol,
          baseURL: saved?.baseURL,
        };
      })
      .toEqual({
        protocol: "chat-completions",
        baseURL: "https://proxy.example.com/v1",
      });
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});
