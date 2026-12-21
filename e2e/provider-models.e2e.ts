/**
 * The provider dialog keeps connection and model choice on one page.
 *
 * The fake provider is the only source of the model list, so the case proves
 * the explicit fetch, the model selection, the saved capabilities, and the
 * unset new-session default at the same time.
 */
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { postRpc, startStack } from "./harness";
import type { Stack } from "./harness";

/** The name of the provider this case creates; the seeded `Fake` stays untouched. */
const ADDED = "Probe provider";
const MODEL = "fake-fast";
const OTHER_MODEL = "fake-other";
const UPDATED_MODEL = "fake-new";

type SettingsSnapshot = {
  defaultModel?: { providerId: string; modelId: string } | null;
  providers?: {
    id: string;
    models: Record<string, unknown>[];
    name: string;
  }[];
};

async function savedSettings(
  stack: Stack
): Promise<SettingsSnapshot | undefined> {
  const saved = await postRpc(stack, "setting/get", {});
  return (saved.json as { json?: SettingsSnapshot }).json;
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

test("a provider and its models are created on one page", async ({ page }) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    const scenario = {
      models: [MODEL, OTHER_MODEL],
      name: "provider-models",
      rules: [{ answer: "OK" }],
    };
    stack = await startStack({ scenario });
    await openProviderSettings(page, stack.loginUrl);

    await page.getByRole("button", { name: "Add provider" }).click();
    await page.getByPlaceholder("e.g. OpenRouter").fill(ADDED);
    await page
      .getByPlaceholder("https://api.example.com/v1")
      .fill(stack.fake.baseURL);

    await page.getByRole("button", { name: "Fetch models" }).click();

    const model = page.getByRole("checkbox", { name: MODEL, exact: true });
    const otherModel = page.getByRole("checkbox", {
      name: OTHER_MODEL,
      exact: true,
    });
    const fetchModels = page.getByRole("button", {
      name: "Fetch models",
      exact: true,
    });
    await expect(model).toBeVisible();
    await expect(otherModel).toBeVisible();
    await expect(fetchModels).toBeEnabled();
    await model.check();
    await expect(
      page.getByRole("button", { name: "Create provider (1 model)" })
    ).toBeEnabled();

    scenario.models = [MODEL, UPDATED_MODEL];
    const updatedModel = page.getByRole("checkbox", {
      name: UPDATED_MODEL,
      exact: true,
    });
    const secondFetch = page.waitForRequest((request) =>
      request.url().includes("listModels")
    );
    await fetchModels.click();
    await secondFetch;
    await expect(fetchModels).toBeEnabled();
    await expect(updatedModel).toBeVisible();
    await expect(otherModel).toHaveCount(0);
    await expect(model).toBeVisible();
    await expect(model).toBeChecked();
    await expect(
      page.getByRole("button", { name: "Create provider (1 model)" })
    ).toBeEnabled();

    await page.getByRole("button", { name: "Select all results" }).click();
    await expect(model).toBeChecked();
    await expect(updatedModel).toBeChecked();

    await page.getByRole("button", { name: `Remove ${UPDATED_MODEL}` }).click();
    await expect(updatedModel).not.toBeChecked();
    await expect(
      page.getByRole("button", { name: "Create provider (1 model)" })
    ).toBeVisible();
    await updatedModel.check();
    await expect(updatedModel).toBeChecked();
    await expect(
      page.getByRole("button", { name: "Create provider (2 models)" })
    ).toBeVisible();

    await page
      .getByRole("button", { name: "Create provider (2 models)" })
      .click();
    await expect(
      page.getByRole("button", { name: ADDED, exact: true })
    ).toBeVisible();

    const settings = await savedSettings(stack);
    const provider = settings?.providers?.find((entry) => entry.name === ADDED);
    expect(provider).toBeDefined();
    expect(provider?.models).toHaveLength(2);
    expect(provider?.models).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ active: true, id: MODEL, name: MODEL }),
        expect.objectContaining({
          active: true,
          id: UPDATED_MODEL,
          name: UPDATED_MODEL,
        }),
      ])
    );
    for (const savedModel of provider?.models ?? []) {
      expect(savedModel).not.toHaveProperty("reasoning");
      expect(savedModel).not.toHaveProperty("modalities");
      expect(savedModel).not.toHaveProperty("limit");
    }
    expect(settings?.defaultModel).toBeNull();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("the edit dialog adds models in a separate dialog", async ({ page }) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();
    await openProviderSettings(page, stack.loginUrl);

    await page.getByRole("button", { name: "Add provider" }).click();
    await page.getByPlaceholder("e.g. OpenRouter").fill("Edit target");
    await page
      .getByPlaceholder("https://api.example.com/v1")
      .fill(stack.fake.baseURL);
    await page.getByRole("button", { name: "Save without models" }).click();
    await expect(
      page.getByRole("button", { name: "Edit target", exact: true })
    ).toBeVisible();

    await page
      .getByRole("button", { name: "Edit target", exact: true })
      .click();
    const addModels = page.getByRole("button", { name: "Add models" });
    await expect(addModels).toBeVisible();
    await addModels.click();

    await expect(
      page.getByRole("textbox", {
        name: "Search models or enter a model id",
      })
    ).toBeFocused();
    const model = page.getByRole("checkbox", { name: MODEL, exact: true });
    await expect(model).toBeVisible();
    await expect(page.getByRole("button", { name: "Add 0" })).toBeDisabled();

    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("textbox", {
        name: "Search models or enter a model id",
      })
    ).toHaveCount(0);
    await expect(addModels).toBeFocused();
    await expect(page.getByRole("button", { name: "Edit model" })).toHaveCount(
      0
    );

    await addModels.click();
    await page.getByRole("checkbox", { name: MODEL, exact: true }).check();
    await page
      .getByRole("dialog")
      .last()
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    await expect(
      page.getByRole("textbox", {
        name: "Search models or enter a model id",
      })
    ).toHaveCount(0);
    await expect(addModels).toBeFocused();
    await expect(page.getByRole("button", { name: "Edit model" })).toHaveCount(
      0
    );

    await addModels.click();
    await page.getByRole("checkbox", { name: MODEL, exact: true }).check();
    await page.mouse.click(8, 8);
    await expect(
      page.getByRole("textbox", {
        name: "Search models or enter a model id",
      })
    ).toHaveCount(0);
    await expect(addModels).toBeVisible();
    await expect(addModels).toBeFocused();
    await expect(page.getByRole("button", { name: "Edit model" })).toHaveCount(
      0
    );

    await addModels.click();
    await page.getByRole("checkbox", { name: MODEL, exact: true }).check();
    await page.getByRole("button", { name: "Add 1" }).click();
    await expect(
      page.getByRole("button", { name: "Edit model" })
    ).toBeVisible();

    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Edit target", exact: true })
    ).toBeVisible();
    const beforeSave = await savedSettings(stack);
    expect(
      beforeSave?.providers?.find((entry) => entry.name === "Edit target")
        ?.models
    ).toHaveLength(0);

    await page
      .getByRole("button", { name: "Edit target", exact: true })
      .click();
    await expect(addModels).toBeVisible();

    await addModels.click();
    await page.getByRole("checkbox", { name: MODEL, exact: true }).check();
    await page.getByRole("button", { name: "Add 1" }).click();
    await expect(
      page.getByRole("textbox", {
        name: "Search models or enter a model id",
      })
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Edit model" })
    ).toBeVisible();

    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Edit target", exact: true })
    ).toContainText("1 model");

    await page
      .getByRole("button", { name: "Edit target", exact: true })
      .click();
    await page
      .getByPlaceholder("https://api.example.com/v1")
      .fill("http://127.0.0.1:1/v1");
    await expect(
      page.getByRole("button", { name: "Edit model" })
    ).toBeVisible();

    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Edit target", exact: true })
    ).toContainText("1 model");

    const afterEdit = await savedSettings(stack);
    const editedProvider = afterEdit?.providers?.find(
      (entry) => entry.name === "Edit target"
    );
    expect(editedProvider?.models).toHaveLength(1);
    expect(editedProvider?.models?.[0]).toMatchObject({
      id: MODEL,
      name: MODEL,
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

    await page.getByRole("button", { name: "Add provider" }).click();
    await page.getByPlaceholder("e.g. OpenRouter").fill("Manual provider");
    await page
      .getByPlaceholder("https://api.example.com/v1")
      .fill("http://127.0.0.1:1/v1");
    await page.getByRole("button", { name: "Fetch models" }).click();

    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: /model list could not be read/u })
    ).toBeVisible();
    const retry = page.getByRole("button", { name: "Retry" });
    await expect(retry).toBeVisible();
    const retryRequest = page.waitForRequest((request) =>
      request.url().includes("listModels")
    );
    await retry.click();
    await retryRequest;
    await expect(retry).toBeVisible();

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

test("changing a connection field clears the fetched models", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();
    await openProviderSettings(page, stack.loginUrl);

    await page.getByRole("button", { name: "Add provider" }).click();
    await page.getByPlaceholder("e.g. OpenRouter").fill("Back provider");
    await page
      .getByPlaceholder("https://api.example.com/v1")
      .fill(stack.fake.baseURL);

    const model = page.getByRole("checkbox", { name: MODEL, exact: true });
    const fetchModels = page.getByRole("button", { name: "Fetch models" });
    const expectModelsCleared = async () => {
      await expect(
        page.getByRole("button", { name: `Remove ${MODEL}` })
      ).toHaveCount(0);
      await expect(page.getByRole("checkbox")).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Create provider (0 models)" })
      ).toBeDisabled();
    };
    const fetchAndSelect = async () => {
      await fetchModels.click();
      await expect(model).toBeVisible();
      await model.check();
      await expect(
        page.getByRole("button", { name: `Remove ${MODEL}` })
      ).toBeVisible();
    };

    await fetchAndSelect();

    // A name change keeps the fetched rows and the selected models.
    await page
      .getByPlaceholder("e.g. OpenRouter")
      .fill("Back provider renamed");
    await expect(
      page.getByRole("button", { name: `Remove ${MODEL}` })
    ).toBeVisible();
    await expect(model).toBeVisible();

    await page.getByRole("button", { name: "Responses", exact: true }).click();
    await expectModelsCleared();
    await page
      .getByRole("button", { name: "Chat Completions", exact: true })
      .click();

    await fetchAndSelect();
    const apiKey = page.getByPlaceholder("e.g. sk-...");
    await apiKey.click();
    await apiKey.fill("probe-key");
    await expectModelsCleared();

    await fetchAndSelect();
    await page
      .getByRole("button", { name: "Extra headers", exact: true })
      .click();
    await page
      .getByRole("textbox", { name: "Extra headers" })
      .fill("X-Probe: yes");
    await expectModelsCleared();

    await fetchAndSelect();
    await page
      .getByPlaceholder("https://api.example.com/v1")
      .fill("http://127.0.0.1:1/v1");
    await expectModelsCleared();
    await expect(fetchModels).toBeVisible();

    await fetchModels.click();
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
