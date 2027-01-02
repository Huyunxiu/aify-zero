/**
 * Network Access and Pair Computer endpoint switching (AIFY0-341).
 *
 * Proves:
 * 1. A fresh loopback-only Brain shows the honest warning and lets the Operator
 *    enable LAN access, which clears the warning and locks a persisted fixed port.
 * 2. The Pair Computer dialog mints one Pairing Code and keeps it while the
 *    Operator switches between candidate endpoints, enters invalid and valid
 *    custom addresses, and switches among the three install commands and QR link.
 */
import { expect, test } from "@playwright/test";

import { postRpc, startStack } from "./harness";

interface NetworkAccessSnapshot {
  readonly accessMode: string;
  readonly lanAccessEnabled: boolean;
  readonly fixedPort: number | null;
  readonly recommendedEndpoint: { readonly url: string } | null;
  readonly endpoints: readonly {
    readonly kind: string;
    readonly url: string;
  }[];
}

const resultOf = (response: { readonly json: unknown }): unknown =>
  (response.json as { readonly json: unknown }).json;

const LOOPBACK_WARNING =
  "This Brain only listens on localhost (127.0.0.1). Other computers cannot reach it yet.";

test("Network Access locks LAN port and Pair Computer switches endpoints without re-minting", async ({
  page,
}) => {
  let stack: Awaited<ReturnType<typeof startStack>> | undefined;
  let failed = true;
  try {
    stack = await startStack({ scenario: "slow-answer" });
    const mintRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/rpc/computer/createPairingCode")) {
        mintRequests.push(request.url());
      }
    });

    await page.goto(stack.loginUrl);
    await page
      .getByRole("button", { name: "New Session", exact: true })
      .waitFor();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Computers", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Computers", exact: true })
    ).toBeVisible();
    await expect(page.getByText("Local only", { exact: true })).toBeVisible();
    const brainIdElement = page
      .locator("code", { hasText: /^aify_br_/u })
      .first();
    const brainIdRaw = await brainIdElement.textContent();
    const brainIdText = brainIdRaw?.trim() ?? "";
    expect(brainIdText).toMatch(/^aify_br_/u);
    const warning = page.getByText(LOOPBACK_WARNING, { exact: true });
    await expect(warning).toBeVisible();

    // The Pair Computer dialog shows the same honest warning before LAN access.
    await page
      .getByRole("button", { name: "Pair Computer", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Pair Remote Computer" });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByText(LOOPBACK_WARNING, { exact: true })
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Done", exact: true }).click();
    await expect(dialog).toBeHidden();

    // Enable LAN from the top banner: warning clears, port locks, badge becomes LAN.
    await page
      .getByRole("button", { name: "Enable LAN Access", exact: true })
      .click();
    await expect(page.getByText("Local only", { exact: true })).toHaveCount(0);
    await expect(warning).toHaveCount(0);
    const access = resultOf(
      await postRpc(stack, "network/getAccess", {})
    ) as NetworkAccessSnapshot;
    expect(access.accessMode).toBe("lan");
    expect(access.lanAccessEnabled).toBe(true);
    expect(typeof access.fixedPort).toBe("number");
    expect(access.recommendedEndpoint).not.toBeNull();
    const lanOrigin = access.recommendedEndpoint!.url;
    const loopbackUrl = access.endpoints.find(
      (endpoint) => endpoint.kind === "loopback"
    )!.url;
    await expect(
      page.getByText(`Port ${String(access.fixedPort)}`, { exact: true })
    ).toBeVisible();

    // Mint one Pairing Code inside the LAN-enabled dialog.
    await page
      .getByRole("button", { name: "Pair Computer", exact: true })
      .click();
    await dialog
      .getByRole("textbox", { name: "Computer name" })
      .fill("Switch Box");
    await dialog
      .getByRole("button", { name: "Generate Pairing Code", exact: true })
      .click();
    const codeElement = dialog.locator("code", { hasText: /^aify-pair-/u });
    await expect(codeElement).toBeVisible();
    const pairingCodeRaw = await codeElement.textContent();
    const pairingCode = pairingCodeRaw?.trim() ?? "";
    expect(pairingCode).toMatch(/^aify-pair-/u);
    expect(mintRequests).toHaveLength(1);

    const command = dialog.locator('input[aria-label="Worker command"]');
    await expect(command).toHaveValue(new RegExp(loopbackEscape(lanOrigin)));
    expect(await command.inputValue()).toContain(pairingCode);

    // Switching to the Local candidate must stick instead of reverting to LAN.
    const endpointTrigger = dialog.locator(
      'button[aria-label="Brain address"]'
    );
    await endpointTrigger.click();
    await page
      .locator('[role="option"]')
      .filter({ hasText: "[Local]" })
      .first()
      .click();
    await expect(endpointTrigger).toContainText("[Local]");
    await expect(command).toHaveValue(new RegExp(loopbackEscape(loopbackUrl)));
    expect(await command.inputValue()).toContain(pairingCode);

    // Switching back to LAN updates the command without minting another code.
    await endpointTrigger.click();
    await page
      .locator('[role="option"]')
      .filter({ hasText: "[LAN]" })
      .first()
      .click();
    await expect(endpointTrigger).toContainText("[LAN]");
    await expect(command).toHaveValue(new RegExp(loopbackEscape(lanOrigin)));

    // Custom address: partial input shows an inline alert; a valid origin updates
    // all three commands and the QR deep link with the same Pairing Code.
    await endpointTrigger.click();
    await page
      .locator('[role="option"]')
      .filter({ hasText: "Custom address" })
      .first()
      .click();
    const customInput = dialog.locator(
      'input[aria-label="Custom Brain address"]'
    );
    await customInput.fill("h");
    await expect(dialog.getByRole("alert")).toContainText(
      "Enter a valid http:// or https:// address."
    );
    await expect(
      dialog.locator('input[aria-label="Worker command"]')
    ).toHaveCount(0);
    await customInput.fill("https://custom.brain.example.com/");
    await expect(command).toHaveValue(/https:\/\/custom\.brain\.example\.com/u);
    expect(await command.inputValue()).toContain(pairingCode);

    await dialog.getByText("Windows PowerShell", { exact: true }).click();
    await expect(command).toHaveValue(
      /^irm 'https:\/\/custom\.brain\.example\.com\//u
    );
    await dialog.getByText("CLI", { exact: true }).click();
    await expect(command).toHaveValue(
      /^aify worker join 'https:\/\/custom\.brain\.example\.com'/u
    );
    await dialog.getByText("QR Code", { exact: true }).click();
    const deepLink = dialog.locator('input[aria-label="Pairing deep link"]');
    await expect(deepLink).toBeVisible();
    const deepLinkValue = await deepLink.inputValue();
    expect(deepLinkValue).toContain(
      encodeURIComponent("https://custom.brain.example.com")
    );
    expect(deepLinkValue).toContain(pairingCode);
    expect(deepLinkValue).toContain(encodeURIComponent(brainIdText));
    const qrSvg = dialog.locator('svg[aria-label="Pairing QR code"]');
    await expect(qrSvg).toBeVisible();
    const viewBox = (await qrSvg.getAttribute("viewBox")) ?? "";
    const total = Number(viewBox.split(" ")[2]);
    expect(total).toBeGreaterThanOrEqual(21);
    expect(mintRequests).toHaveLength(1);
    failed = false;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

function loopbackEscape(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
