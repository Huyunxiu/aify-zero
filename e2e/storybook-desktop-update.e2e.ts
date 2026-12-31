import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

const STORYBOOK_ORIGIN = "http://127.0.0.1:6006";

const storyUrl = (id: string, globals?: string): string =>
  `${STORYBOOK_ORIGIN}/iframe.html?id=${id}&viewMode=story${
    globals === undefined ? "" : `&globals=${globals}`
  }`;

const browserErrors = (page: Page): string[] => {
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(message.text());
    }
  });
  return errors;
};

async function openStory(
  page: Page,
  id: string,
  globals?: string
): Promise<void> {
  await page.goto(storyUrl(id, globals), { waitUntil: "load" });
  await expect(page.locator("#storybook-root")).not.toBeEmpty();
}

test("every desktop update story loads without browser errors", async ({
  page,
}) => {
  const response = await page.request.get(`${STORYBOOK_ORIGIN}/index.json`);
  expect(response.ok()).toBe(true);
  const index = (await response.json()) as {
    entries: Record<string, { id: string; title: string }>;
  };
  const stories = Object.values(index.entries).filter(({ title }) =>
    /UpdateSettings|SidebarUpdateItem/u.test(title)
  );
  expect(stories).toHaveLength(18);

  const errors = browserErrors(page);
  for (const story of stories) {
    errors.length = 0;
    await openStory(page, story.id);
    const text = (await page.locator("#storybook-root").textContent()) ?? "";
    expect(text.trim().length, story.id).toBeGreaterThan(0);
    expect(errors, story.id).toStrictEqual([]);
  }
});

test("the interactive update story reaches ready through real buttons", async ({
  page,
}) => {
  const errors = browserErrors(page);
  await openStory(
    page,
    "blocks-settings-updatesettings--interactive-flow",
    "language:en-US;mode:dark;theme:system"
  );
  expect(await page.evaluate(() => typeof window.aifyDesktop)).toBe(
    "undefined"
  );

  await page.getByRole("button", { name: "Check for updates" }).click();
  await page.getByRole("button", { name: "Checking…" }).waitFor();
  await page.getByText("Update 0.0.2-beta.1 available").waitFor();
  await page.getByRole("button", { name: "Update", exact: true }).click();
  await page.getByRole("button", { name: "Cancel" }).waitFor();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByText("Update 0.0.2-beta.1 available").waitFor();
  await page.getByRole("button", { name: "Update", exact: true }).click();
  await page.getByRole("button", { name: "Retry" }).waitFor({ timeout: 5000 });
  expect((await page.locator("#storybook-root").textContent()) ?? "").toContain(
    "Simulated download failure"
  );
  await page.getByRole("button", { name: "Retry" }).click();
  await page
    .getByRole("button", { name: "Verifying…" })
    .waitFor({ timeout: 5000 });
  await page
    .getByRole("button", { name: "Restart now" })
    .waitFor({ timeout: 5000 });
  expect((await page.locator("#storybook-root").textContent()) ?? "").toContain(
    "Update ready"
  );
  expect(errors).toStrictEqual([]);
});

test("all update states show both languages and a non-default theme", async ({
  page,
}) => {
  const combos = [
    ["theme:system;mode:light;language:en-US", "en"],
    ["theme:slate;mode:dark;language:zh-CN", "zh"],
  ] as const;

  for (const [globals, language] of combos) {
    await openStory(
      page,
      "blocks-settings-updatesettings--all-states",
      globals
    );
    await expect
      .poll(() =>
        page.evaluate(() => ({
          dark: document.documentElement.classList.contains("dark"),
          lang: document.documentElement.lang,
          light: document.documentElement.classList.contains("light"),
          theme: document.documentElement.dataset.theme,
        }))
      )
      .toStrictEqual({
        dark: language === "zh",
        lang: language === "en" ? "en-US" : "zh-CN",
        light: language === "en",
        theme: language === "en" ? undefined : "slate",
      });
    const settingsText =
      (await page.locator("#storybook-root").textContent()) ?? "";
    const expectedSettings =
      language === "en"
        ? [
            "Updates",
            "Check for updates",
            "Checking…",
            "Up to date",
            "Update 0.0.2-beta.1 available",
            "Downloading 0.0.2-beta.1",
            "Verifying…",
            "Update ready",
            "Retry",
            "Update mode",
            "Update channel",
            "Cancel",
            "Restart now",
          ]
        : [
            "更新",
            "检查更新",
            "正在检查…",
            "已是最新版本",
            "发现新版本 0.0.2-beta.1",
            "正在下载 0.0.2-beta.1",
            "正在校验…",
            "新版本已就绪",
            "重试",
            "更新模式",
            "更新通道",
            "取消",
            "立即重启",
          ];
    for (const phrase of expectedSettings) {
      expect(settingsText, globals).toContain(phrase);
    }
    expect(settingsText).not.toContain("settings.general.updates");
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth
      )
    ).toBe(false);

    await openStory(page, "blocks-sidebarupdateitem--all-states", globals);
    const sidebarText =
      (await page.locator("#storybook-root").textContent()) ?? "";
    const expectedSidebar =
      language === "en"
        ? [
            "Update to 0.0.2-beta.1",
            "Downloading 42%",
            "Verifying…",
            "Restart to update",
          ]
        : [
            "更新至 0.0.2-beta.1",
            "下载中 42%",
            "校验中…",
            "新版本已就绪，立即重启",
          ];
    for (const phrase of expectedSidebar) {
      expect(sidebarText, globals).toContain(phrase);
    }
  }
});

test("worst-case text and the sidebar stay inside their frames", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await openStory(
    page,
    "blocks-settings-updatesettings--worst-case",
    "language:en-US;mode:dark;theme:system"
  );

  for (const viewport of [
    { width: 900, height: 600 },
    { width: 420, height: 700 },
    { width: 360, height: 740 },
  ]) {
    await page.setViewportSize(viewport);
    const layout = await page.evaluate(() => {
      const root = document.documentElement;
      const offside = [
        ...document.querySelectorAll("#storybook-root *"),
      ].filter((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const invisible =
          style.opacity === "0" || style.clipPath.includes("inset(50%)");
        return (
          !invisible &&
          rect.width > 0 &&
          (rect.right > innerWidth + 0.5 || rect.left < -0.5)
        );
      });
      return {
        clientWidth: root.clientWidth,
        offside: offside.length,
        scrollWidth: root.scrollWidth,
      };
    });
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth);
    expect(layout.offside).toBe(0);
  }

  const errorMessage = page
    .locator('[data-slot="item-description"]')
    .filter({ hasText: "SHA-256 verification failed" });
  await expect(errorMessage).toHaveCount(1);
  const messageLayout = await errorMessage.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
    textLength: element.textContent?.length ?? 0,
  }));
  expect(messageLayout.textLength).toBeGreaterThan(200);
  expect(messageLayout.scrollHeight).toBeLessThanOrEqual(
    messageLayout.clientHeight + 1
  );

  await page.setViewportSize({ width: 800, height: 500 });
  await openStory(
    page,
    "blocks-sidebarupdateitem--worst-case",
    "language:en-US;mode:dark;theme:system"
  );
  const sidebar = page.locator(
    '#storybook-root div[class~="w-(--sidebar-width)"]'
  );
  await expect(sidebar).toHaveCount(1);
  expect(
    await sidebar.evaluate((element) => element.getBoundingClientRect().width)
  ).toBe(256);
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth
    )
  ).toBe(false);

  await openStory(
    page,
    "blocks-sidebarupdateitem--all-states",
    "language:en-US;mode:dark;theme:system"
  );
  const sections = page
    .locator("#storybook-root section")
    .filter({ has: page.locator("button") });
  await expect(sections).toHaveCount(4);
  const firstLabels = [
    "Update to 0.0.2-beta.1",
    "Downloading 42%",
    "Verifying…",
    "Restart to update",
  ];
  const iconLabels = ["Bots", "Projects", "Automations", "Settings"];
  for (let index = 0; index < firstLabels.length; index += 1) {
    const buttons = sections.nth(index).getByRole("button");
    await expect(buttons).toHaveCount(5);
    await expect(buttons.nth(0)).toContainText(firstLabels[index] ?? "");
    for (let iconIndex = 0; iconIndex < iconLabels.length; iconIndex += 1) {
      await expect(buttons.nth(iconIndex + 1)).toHaveAccessibleName(
        iconLabels[iconIndex] ?? ""
      );
    }
    const updateBox = await buttons.nth(0).boundingBox();
    const settingsBox = await buttons.nth(4).boundingBox();
    expect(updateBox?.y).toBeLessThan(
      settingsBox?.y ?? Number.NEGATIVE_INFINITY
    );
  }
  const widths = await page.evaluate(() =>
    [...document.querySelectorAll("#storybook-root div")]
      .filter((element) => element.classList.contains("w-(--sidebar-width)"))
      .map((element) => element.getBoundingClientRect().width)
  );
  expect(widths).toStrictEqual([256, 256, 256, 256]);
});
