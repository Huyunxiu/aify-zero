import { expect, test } from "@playwright/test";
import { ACCESS_TOKEN_STORAGE_KEY } from "@workspace/shared/constants";

import { startStack } from "./harness";
import type { Stack } from "./harness";

test("The sign-in gate redeems a ticket when the stored token is refused", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();

    // Seed a refused Access Token before the gate starts its first probe.
    await page.addInitScript(
      ({ key, token }) => {
        window.localStorage.setItem(key, token);
      },
      { key: ACCESS_TOKEN_STORAGE_KEY, token: "refused-token" }
    );

    await page.goto(stack.loginUrl);

    await expect(
      page.getByRole("button", { name: "New Session", exact: true })
    ).toBeVisible();
    await expect(page).not.toHaveURL(/[?&]ticket=/u);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});
