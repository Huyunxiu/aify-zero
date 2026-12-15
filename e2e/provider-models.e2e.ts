/**
 * The provider dialog asks for the connection, then for the models.
 *
 * The fake provider is the only source of the model list, so the case proves
 * the automatic fetch, the model selection, the default model, and the saved
 * capabilities at the same time.
 */
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { postRpc, startStack } from "./harness";
import type { Stack } from "./harness";

/** The name of the provider this case creates; the seeded `Fake` stays untouched. */
const ADDED = "Probe provider";
const MODEL = "fake-fast";
const OTHER_MODEL = "fake-other";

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

async function startNewProvider(
  page: Page,
  name: string,
  baseURL: string
): Promise<void> {
  await page.getByRole("button", { name: "Add provider" }).click();
  await page.getByPlaceholder("e.g. OpenRouter").fill(name);
  await page.getByPlaceholder("https://api.example.com/v1").fill(baseURL);
  await page.getByRole("button", { name: "Next" }).click();
}

test("a new provider and its model are created in two steps", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack({
      scenario: {
        models: [MODEL, OTHER_MODEL],
        name: "provider-models",
        rules: [{ answer: "OK" }],
      },
    });
    await openProviderSettings(page, stack.loginUrl);

    await page.getByRole("button", { name: "Add provider" }).click();
    await expect(
      page.getByText("Connect provider", { exact: true })
    ).toBeVisible();
    await expect(
      page.getByText("Choose models", { exact: true })
    ).toBeVisible();
    await page.getByPlaceholder("e.g. OpenRouter").fill(ADDED);
    await page
      .getByPlaceholder("https://api.example.com/v1")
      .fill(stack.fake.baseURL);
    await expect(page.getByRole("button", { name: "Add models" })).toHaveCount(
      0
    );

    await page.getByRole("button", { name: "Next" }).click();
    await expect(
      page.getByRole("textbox", {
        name: "Search models or enter a model id",
      })
    ).toBeFocused();

    // Entering the model step fetches the list; no Fetch button is present.
    const model = page.getByRole("checkbox", { name: MODEL, exact: true });
    const otherModel = page.getByRole("checkbox", {
      name: OTHER_MODEL,
      exact: true,
    });
    await expect(model).toBeVisible();
    await expect(otherModel).toBeVisible();
    await expect(model).not.toBeChecked();
    await expect(
      page.getByRole("button", { name: "Create provider (0 models)" })
    ).toBeDisabled();

    await page.getByRole("button", { name: "Select all results" }).click();
    await expect(model).toBeChecked();
    await expect(otherModel).toBeChecked();

    await page.getByRole("button", { name: `Remove ${OTHER_MODEL}` }).click();
    await expect(otherModel).not.toBeChecked();
    await expect(
      page.getByRole("button", { name: "Create provider (1 model)" })
    ).toBeVisible();
    await otherModel.check();
    await expect(otherModel).toBeChecked();
    await expect(
      page.getByRole("button", { name: "Create provider (2 models)" })
    ).toBeVisible();

    const defaultSelect = page.getByRole("combobox", {
      name: "Default model for new sessions",
    });
    await expect(defaultSelect).toContainText(MODEL);
    await defaultSelect.click();
    await page.getByRole("option", { name: OTHER_MODEL, exact: true }).click();
    await expect(defaultSelect).toContainText(OTHER_MODEL);

    await page
      .getByRole("button", { name: "Create provider (2 models)" })
      .click();
    await expect(
      page.getByRole("button", { name: ADDED, exact: true })
    ).toBeVisible();

    const saved = await postRpc(stack, "setting/get", {});
    const settings = (
      saved.json as {
        json?: {
          providers?: {
            id: string;
            name: string;
            models: Record<string, unknown>[];
          }[];
          defaultModel?: { providerId: string; modelId: string } | null;
        };
      }
    ).json;
    const provider = settings?.providers?.find((entry) => entry.name === ADDED);
    expect(provider).toBeDefined();
    expect(provider?.models).toHaveLength(2);
    expect(provider?.models).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ active: true, id: MODEL, name: MODEL }),
        expect.objectContaining({
          active: true,
          id: OTHER_MODEL,
          name: OTHER_MODEL,
        }),
      ])
    );
    for (const savedModel of provider?.models ?? []) {
      expect(savedModel).not.toHaveProperty("reasoning");
      expect(savedModel).not.toHaveProperty("modalities");
      expect(savedModel).not.toHaveProperty("limit");
    }
    expect(settings?.defaultModel).toEqual({
      modelId: OTHER_MODEL,
      providerId: provider?.id,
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

test("a failed model list still accepts a model id entered by hand", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();
    await openProviderSettings(page, stack.loginUrl);
    await startNewProvider(page, "Manual provider", "http://127.0.0.1:1/v1");

    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: /model list could not be read/u })
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();

    const search = page.getByRole("textbox", {
      name: "Search models or enter a model id",
    });
    await search.fill("probe-model");
    await page
      .getByRole("button", { name: /Use .probe-model. as a model id/u })
      .click();
    await expect(
      page.getByRole("button", { name: "Remove probe-model" })
    ).toBeVisible();

    await page
      .getByRole("button", { name: "Create provider (1 model)" })
      .click();
    await expect(
      page.getByRole("button", { name: "Manual provider", exact: true })
    ).toBeVisible();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("going back and changing the endpoint clears the chosen models", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();
    await openProviderSettings(page, stack.loginUrl);
    await startNewProvider(page, "Back provider", stack.fake.baseURL);

    const model = page.getByRole("checkbox", { name: MODEL, exact: true });
    await expect(model).toBeVisible();
    await model.check();
    await expect(
      page.getByRole("button", { name: `Remove ${MODEL}` })
    ).toBeVisible();

    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.getByPlaceholder("e.g. OpenRouter")).toBeFocused();
    await page
      .getByPlaceholder("e.g. OpenRouter")
      .fill("Back provider renamed");
    await page.getByRole("button", { name: "Next" }).click();

    // A name change keeps the selected models.
    await expect(
      page.getByRole("checkbox", { name: MODEL, exact: true })
    ).toBeChecked();
    await expect(
      page.getByRole("button", { name: `Remove ${MODEL}` })
    ).toBeVisible();

    // The completed step is a second way back.
    await page
      .getByRole("button", { name: "Connect provider", exact: true })
      .click();
    await page
      .getByPlaceholder("https://api.example.com/v1")
      .fill("http://127.0.0.1:1/v1");
    await page.getByRole("button", { name: "Next" }).click();

    await expect(
      page.getByRole("button", { name: `Remove ${MODEL}` })
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Create provider (0 models)" })
    ).toBeDisabled();
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: /model list could not be read/u })
    ).toBeVisible();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("the edit dialog adds models from the same picker", async ({ page }) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();
    await openProviderSettings(page, stack.loginUrl);
    await startNewProvider(page, "Edit target", stack.fake.baseURL);
    await expect(
      page.getByRole("checkbox", { name: MODEL, exact: true })
    ).toBeVisible();
    await page.getByRole("button", { name: "Save without models" }).click();
    await expect(
      page.getByRole("button", { name: "Edit target", exact: true })
    ).toBeVisible();

    await page
      .getByRole("button", { name: "Edit target", exact: true })
      .click();
    await page.getByRole("button", { name: "Add models" }).click();
    await expect(
      page.getByRole("textbox", {
        name: "Search models or enter a model id",
      })
    ).toBeFocused();
    const model = page.getByRole("checkbox", { name: MODEL, exact: true });
    await expect(model).toBeVisible();
    await expect(page.getByRole("button", { name: "Add 0" })).toBeDisabled();
    await model.check();
    await page.getByRole("button", { name: "Add 1" }).click();
    await expect(
      page.getByRole("button", { name: "Edit model" })
    ).toBeVisible();

    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Edit target", exact: true })
    ).toContainText("1 model");
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});
