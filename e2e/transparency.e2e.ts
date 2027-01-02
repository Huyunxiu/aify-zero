import { expect, test } from "@playwright/test";
import type { Locator } from "@playwright/test";

import { startStack } from "./harness";

const alphaOf = (locator: Locator) =>
  locator.evaluate((element) => {
    const context = document.createElement("canvas").getContext("2d");
    if (!context) {
      throw new Error("Canvas is unavailable");
    }
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = getComputedStyle(element).backgroundColor;
    context.fillRect(0, 0, 1, 1);
    return context.getImageData(0, 0, 1, 1).data[3] ?? 0;
  });

test("Transparency keeps the chosen level across reloads and toggles", async ({
  page,
}) => {
  const stack = await startStack({ scenario: "slow-answer" });
  let failed = true;
  try {
    await page.goto(stack.loginUrl);
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Appearance" }).click();
    const toggle = page.getByRole("switch", { name: "Transparency" });
    const level = page.getByRole("slider", { name: "Transparency level" });
    await expect(toggle).not.toBeChecked();
    await expect(level).toHaveCount(0);
    await toggle.press("Space");
    await expect(level).toHaveValue("60");
    const otherTab = await page.context().newPage();
    await otherTab.goto(page.url());
    const otherLevel = otherTab.getByRole("slider", {
      name: "Transparency level",
    });
    await expect(otherLevel).toHaveValue("60");
    await level.press("ArrowRight");
    await expect(otherLevel).toHaveValue("61");
    await otherTab.close();
    await expect(level).toHaveValue("61");
    await page.reload();
    await expect(toggle).toBeChecked();
    await expect(level).toHaveValue("61");
    await toggle.click();
    await expect(level).toHaveCount(0);
    await toggle.click();
    await expect(level).toHaveValue("61");
    failed = false;
  } finally {
    await stack.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("A local image shows through the glass until the reader removes it", async ({
  page,
}) => {
  const stack = await startStack({ scenario: "slow-answer" });
  let failed = true;
  try {
    await page.goto(stack.loginUrl);
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Appearance" }).click();
    const toggle = page.getByRole("switch", { name: "Transparency" });
    await toggle.click();
    const choose = page.getByRole("button", { name: "Choose image" });
    const replace = page.getByRole("button", { name: "Replace image" });
    const blur = page.getByRole("slider", { name: "Background blur" });
    const level = page.getByRole("slider", { name: "Transparency level" });
    const filter = () =>
      page.evaluate(() => getComputedStyle(document.body, "::before").filter);
    await expect(choose).toBeVisible();
    await expect(blur).toHaveCount(0);
    const select = async (color: string) => {
      const png = await page.evaluate((fill) => {
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          throw new Error("Canvas is unavailable");
        }
        ctx.fillStyle = fill;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        return canvas.toDataURL();
      }, color);
      const picker = page.waitForEvent("filechooser");
      await choose.or(replace).click();
      const chooser = await picker;
      await chooser.setFiles({
        name: color + ".png",
        buffer: Buffer.from(png.split(",")[1] ?? "", "base64"),
        mimeType: "image/png",
      });
    };
    const redness = async () => {
      const shot = await page.screenshot({
        clip: { x: 90, y: 605, width: 12, height: 12 },
      });
      return await page.evaluate(async (data) => {
        const image = new Image();
        image.src = "data:image/png;base64," + data;
        await image.decode();
        const ctx = document.createElement("canvas").getContext("2d");
        if (!ctx) {
          throw new Error("Canvas is unavailable");
        }
        ctx.drawImage(image, 0, 0);
        const [red = 0, , blue = 0] = ctx.getImageData(5, 5, 1, 1).data;
        return red - blue;
      }, shot.toString("base64"));
    };
    await select("red");
    await expect(replace).toBeVisible();
    await expect(blur).toHaveValue("0");
    await expect.poll(filter).toContain("blur(0px)");
    await page.getByRole("button", { name: "Back to app" }).click();
    await page.getByRole("button", { name: "New Bot", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "New Bot" });
    await expect(dialog).toBeVisible();
    const backdrop = page.locator('[data-part="dialog-backdrop"]:visible');
    await expect(backdrop).toHaveCSS("backdrop-filter", /blur\([1-9]/);
    const opacity = await dialog.evaluate((element) => {
      const context = document.createElement("canvas").getContext("2d");
      if (!context) {
        throw new Error("Canvas is unavailable");
      }
      context.fillStyle = getComputedStyle(element).backgroundColor;
      context.fillRect(0, 0, 1, 1);
      return (context.getImageData(0, 0, 1, 1).data[3] ?? 0) / 255;
    });
    expect(opacity).toBeGreaterThan(0.5);
    expect(opacity).toBeLessThan(0.85);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    const actions = page.getByRole("button", { name: "Bot actions" }).first();
    await page
      .locator('[data-sidebar="menu-item"]')
      .filter({ has: actions })
      .first()
      .hover();
    await actions.click();
    await expect(page.getByRole("menu")).toHaveCSS(
      "backdrop-filter",
      /blur\([1-9]/
    );
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Appearance" }).click();
    await expect(level).toHaveValue("60");
    const island = page.locator(".island").first();
    const layout = await island.boundingBox();
    await blur.press("End");
    await expect(blur).toHaveValue("32");
    await expect.poll(filter).toContain("blur(32px)");
    await blur.press("ArrowLeft");
    await expect.poll(filter).toContain("blur(31px)");
    await expect(level).toHaveValue("60");
    expect(await island.boundingBox()).toEqual(layout);
    await expect.poll(redness).toBeGreaterThan(35);
    const invalidImage = page.waitForEvent("filechooser");
    await replace.click();
    const picker = await invalidImage;
    await picker.setFiles({
      name: "broken.png",
      mimeType: "image/png",
      buffer: Buffer.from("broken"),
    });
    await expect(
      page.getByText("Cannot load or save this image.", { exact: false })
    ).toBeVisible();
    await expect.poll(redness).toBeGreaterThan(35);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-transparency", value: "reduce" }],
    });
    await expect.poll(redness).toBeLessThan(15);
    await cdp.send("Emulation.setEmulatedMedia", { features: [] });
    await cdp.detach();
    await expect.poll(redness).toBeGreaterThan(35);
    await level.press("Home");
    await expect.poll(redness).toBeLessThan(15);
    await level.press("End");
    await expect(blur).toHaveValue("31");
    await expect.poll(redness).toBeGreaterThan(70);
    await toggle.click();
    await expect(replace).toHaveCount(0);
    await expect(blur).toHaveCount(0);
    await expect.poll(redness).toBeLessThan(15);
    await toggle.click();
    await expect.poll(redness).toBeGreaterThan(70);
    await select("blue");
    await expect.poll(redness).toBeLessThan(-70);
    await page.reload();
    await expect(replace).toBeVisible();
    await expect(blur).toHaveValue("31");
    await expect.poll(filter).toContain("blur(31px)");
    await expect.poll(redness).toBeLessThan(-70);
    await page.getByRole("button", { name: "Remove image" }).click();
    await expect(choose).toBeVisible();
    await expect(blur).toHaveCount(0);
    await expect.poll(filter).toContain("blur(16px)");
    const fallback = await page.evaluate(
      () => getComputedStyle(document.body, "::before").backgroundImage
    );
    expect(fallback).toContain("gradient");
    expect(fallback).not.toContain("blob:");
    await expect.poll(redness).toBeGreaterThan(-60);
    await page.reload();
    await expect(choose).toBeVisible();
    failed = false;
  } finally {
    await stack.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("the sidebar uses a mode-specific hover wash and an 11% selected wash", async ({
  page,
}) => {
  const stack = await startStack({ scenario: "slow-answer" });
  let failed = true;
  try {
    await page.goto(stack.loginUrl);
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Appearance" }).click();
    await page.getByRole("switch", { name: "Transparency" }).click();
    const row = page.getByRole("button", { name: "General", exact: true });
    const selected = page.getByRole("button", {
      name: "Appearance",
      exact: true,
    });
    for (const mode of ["light", "dark"]) {
      if (mode === "dark") {
        await page.evaluate(() => localStorage.setItem("theme", "dark"));
        await page.reload();
        await expect(
          page.getByRole("switch", { name: "Transparency" })
        ).toBeChecked();
      }
      const expectedHover = mode === "light" ? 8 : 15;
      await row.hover();
      await expect
        .poll(async () => [await alphaOf(row), await alphaOf(selected)])
        .toStrictEqual([expectedHover, 28]);
    }
    failed = false;
  } finally {
    await stack.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("the automation settings and save bar show glass without moving", async ({
  page,
}) => {
  const stack = await startStack({ scenario: "slow-answer" });
  let failed = true;
  try {
    await page.goto(stack.loginUrl);
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Appearance" }).click();
    await page.getByRole("switch", { name: "Transparency" }).click();
    await page.getByRole("button", { name: "Back to app" }).click();
    await page
      .getByRole("button", { name: "Automations", exact: true })
      .first()
      .click();
    await page.getByRole("button", { name: "New automation" }).first().click();
    await page.getByRole("textbox", { name: "Prompt" }).fill("Check the draft");
    const card = page
      .locator("dl")
      .filter({ has: page.locator("#automation-output") });
    const bar = page.locator('[data-slot="automation-unsaved-bar"]');
    await expect(bar).toBeVisible();
    await expect(card).toBeVisible();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-transparency", value: "reduce" }],
    });
    const bounds = () => Promise.all([card.boundingBox(), bar.boundingBox()]);
    const original = await bounds();
    const opaque = await card.evaluate(
      (el) => getComputedStyle(el).backgroundColor
    );
    await cdp.send("Emulation.setEmulatedMedia", { features: [] });
    await cdp.detach();
    await expect(card).not.toHaveCSS("background-color", opaque);
    await expect(bar).not.toHaveCSS("background-color", opaque);
    await expect(bar).toHaveCSS("backdrop-filter", /blur\([1-9]/);
    expect(await bounds()).toEqual(original);
    failed = false;
  } finally {
    await stack.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});
