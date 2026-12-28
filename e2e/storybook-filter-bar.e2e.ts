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

test("every filter bar story loads without browser errors", async ({
  page,
}) => {
  const response = await page.request.get(`${STORYBOOK_ORIGIN}/index.json`);
  expect(response.ok()).toBe(true);
  const index = (await response.json()) as {
    entries: Record<string, { id: string; title: string }>;
  };
  const stories = Object.values(index.entries).filter(({ title }) =>
    /FilterBar/u.test(title)
  );
  expect(stories).toHaveLength(6);

  const errors = browserErrors(page);
  for (const story of stories) {
    errors.length = 0;
    await openStory(page, story.id);
    const text = (await page.locator("#storybook-root").textContent()) ?? "";
    expect(text.trim().length, story.id).toBeGreaterThan(0);
    expect(errors, story.id).toStrictEqual([]);
  }
});

test("opens from the keyboard, adds a filter, and closes one layer at a time", async ({
  page,
}) => {
  const errors = browserErrors(page);
  await openStory(
    page,
    "blocks-filterbar--empty",
    "language:en-US;mode:light;theme:system"
  );

  await page.locator("#storybook-root").click({ position: { x: 8, y: 8 } });
  await page.keyboard.press("f");
  const search = page.getByRole("combobox", { name: "Search filters" });
  await expect(search).toBeFocused();
  await expect(page.getByRole("option")).toHaveCount(4);
  await expect(page.getByRole("option", { name: "Status" })).toBeVisible();
  await expect(page.locator('[data-slot="command-empty"]')).toBeHidden();
  await expect(page.locator("kbd")).toContainText("F");

  await page.keyboard.press("Enter");
  const valueSearch = page.getByRole("combobox", {
    name: "Search Status options",
  });
  await expect(valueSearch).toBeFocused();
  await valueSearch.fill("progress");
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-slot="filter-chip"]')).toContainText(
    "In Progress"
  );

  await page.keyboard.press("Escape");
  await expect(search).toBeFocused();
  await expect(page.locator('[data-slot="filter-chip"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
  const trigger = page
    .getByRole("button", { name: "Filter", exact: true })
    .first();
  await expect(trigger).toBeFocused();

  await page.keyboard.press("f");
  await expect(search).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();

  await trigger.click();
  await search.fill("zzzz");
  await expect(page.getByText("No results found")).toBeVisible();
  await page.keyboard.press("Escape");

  expect(errors).toStrictEqual([]);
});

test("Tab and Shift+Tab leave the non-modal filter menu", async ({ page }) => {
  const errors = browserErrors(page);
  await openStory(
    page,
    "blocks-filterbar--empty",
    "language:en-US;mode:light;theme:system"
  );
  const trigger = page.getByRole("button", { name: "Filter" });
  const search = page.getByRole("combobox", { name: "Search filters" });

  await trigger.click();
  await expect(search).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(search).toBeHidden();

  await trigger.click();
  await expect(search).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(trigger).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(search).toBeHidden();
  expect(errors).toStrictEqual([]);
});

test("multi-select keeps the list open and chip editors work", async ({
  page,
}) => {
  const errors = browserErrors(page);
  await openStory(
    page,
    "blocks-filterbar--empty",
    "language:en-US;mode:light;theme:system"
  );

  await page.getByRole("button", { name: "Filter" }).click();
  const search = page.getByRole("combobox", { name: "Search filters" });
  await expect(search).toBeFocused();
  await page.keyboard.press("Enter");

  const valueSearch = page.getByRole("combobox", {
    name: "Search Status options",
  });
  await expect(valueSearch).toBeFocused();
  const multiList = page.locator(
    '[role="listbox"][aria-multiselectable="true"]'
  );
  await expect(multiList).toHaveCount(1);
  await expect(
    page.getByRole("listbox", { name: "Status", exact: true })
  ).toHaveCount(1);

  await valueSearch.fill("todo");
  await page.keyboard.press("Enter");
  await valueSearch.fill("done");
  await page.keyboard.press("Enter");
  await valueSearch.fill("");

  const statusChip = page
    .locator('[data-slot="filter-chip"]')
    .filter({ hasText: "Status" });
  await expect(statusChip).toContainText("Todo");
  await expect(statusChip).toContainText("+1");
  await expect(page.getByRole("option", { name: "Todo" })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  await expect(page.getByRole("option", { name: "Done" })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  await expect(
    page
      .getByRole("option", { name: "Todo" })
      .locator('[data-slot="filter-option-check"]')
  ).toHaveCSS("opacity", "1");
  await expect(
    page
      .getByRole("option", { name: "Triage" })
      .locator('[data-slot="filter-option-check"]')
  ).toHaveCSS("opacity", "0");

  await page.keyboard.press("Escape");
  await expect(search).toBeFocused();
  await page.keyboard.press("Escape");

  await page.getByRole("combobox", { name: "Status", exact: true }).click();
  await expect(multiList).toHaveCount(1);
  await expect(page.getByRole("option", { name: "Todo" })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  await expect(page.getByRole("option", { name: "Done" })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("combobox", { name: "Status", exact: true })
  ).toBeFocused();

  await statusChip
    .getByRole("button", { name: "is any of", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "is not" }).click();
  await expect(
    statusChip.getByRole("button", { name: "is none of", exact: true })
  ).toBeVisible();
  await expect(statusChip).toContainText("Todo");
  await expect(statusChip).toContainText("+1");

  expect(errors).toStrictEqual([]);
});

test("clicking another field switches value menus in one click", async ({
  page,
}) => {
  await openStory(
    page,
    "blocks-filterbar--empty",
    "language:en-US;mode:light;theme:system"
  );
  await page.getByRole("button", { name: "Filter" }).click();
  await page.getByRole("option", { name: "Status", exact: true }).click();
  await expect(
    page.getByRole("option", { name: "Triage", exact: true })
  ).toBeVisible();

  await page.getByRole("option", { name: "Priority", exact: true }).click();
  await expect(
    page.getByRole("option", { name: "No priority", exact: true })
  ).toBeVisible();
  await expect(
    page.getByRole("option", { name: "Triage", exact: true })
  ).toBeHidden();
});

test("a single-value field selection closes both layers", async ({ page }) => {
  const errors = browserErrors(page);
  await openStory(
    page,
    "blocks-filterbar--empty",
    "language:en-US;mode:light;theme:system"
  );

  await page.getByRole("button", { name: "Filter" }).click();
  const search = page.getByRole("combobox", { name: "Search filters" });
  await expect(search).toBeFocused();
  await page.keyboard.type("priority");
  await page.keyboard.press("Enter");

  const valueSearch = page.getByRole("combobox", {
    name: "Search Priority options",
  });
  await expect(valueSearch).toBeFocused();
  await page.keyboard.type("high");
  await page.keyboard.press("Enter");

  const trigger = page
    .getByRole("button", { name: "Filter", exact: true })
    .first();
  await expect(search).toBeHidden();
  await expect(trigger).toBeFocused();
  const chip = page.locator('[data-slot="filter-chip"]');
  await expect(chip).toContainText("Priority");
  await expect(chip).toContainText("High");
  expect(errors).toStrictEqual([]);
});

test("deselecting the last value removes its chip and returns focus", async ({
  page,
}) => {
  const errors = browserErrors(page);
  await openStory(
    page,
    "blocks-filterbar--empty",
    "language:en-US;mode:light;theme:system"
  );

  await page.getByRole("button", { name: "Filter" }).click();
  await page.keyboard.press("Enter");
  const valueSearch = page.getByRole("combobox", {
    name: "Search Status options",
  });
  await expect(valueSearch).toBeFocused();
  await page.keyboard.type("todo");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  const chipValue = page.getByRole("combobox", {
    name: "Status",
    exact: true,
  });
  await chipValue.click();
  await page.getByRole("option", { name: "Todo" }).click();

  await expect(page.locator('[data-part="filter-bar"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="filter-chip"]')).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Filter", exact: true })
  ).toBeFocused();
  expect(errors).toStrictEqual([]);
});

test("the value flyout flips and stays inside a narrow viewport", async ({
  page,
}) => {
  const errors = browserErrors(page);
  await page.setViewportSize({ width: 760, height: 720 });
  await openStory(
    page,
    "blocks-filterbar--empty",
    "language:en-US;mode:light;theme:system"
  );

  await page.getByRole("button", { name: "Filter" }).click();
  await page.keyboard.press("Enter");
  const valueMenu = page.locator('[data-slot="select-content"][data-open]');
  await expect(valueMenu).toBeVisible();

  const bounds = await valueMenu.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right,
      side: element.dataset.side,
      top: rect.top,
      viewportHeight: window.innerHeight,
      viewportWidth: window.innerWidth,
    };
  });

  expect(bounds.side).toBe("left");
  expect(bounds.left).toBeGreaterThanOrEqual(0);
  expect(bounds.right).toBeLessThanOrEqual(bounds.viewportWidth);
  expect(bounds.top).toBeGreaterThanOrEqual(0);
  expect(bounds.bottom).toBeLessThanOrEqual(bounds.viewportHeight);
  expect(errors).toStrictEqual([]);
});

test("clear and removing the last chip hide the bar and return focus", async ({
  page,
}) => {
  const errors = browserErrors(page);
  await openStory(
    page,
    "blocks-filterbar--active",
    "language:en-US;mode:light;theme:system"
  );
  const bar = page.locator('[data-part="filter-bar"]');
  await expect(bar).toBeVisible();

  await page.getByRole("button", { name: "Clear all filters" }).click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Filter" })).toBeFocused();

  await openStory(
    page,
    "blocks-filterbar--active",
    "language:en-US;mode:light;theme:system"
  );
  await page.getByRole("button", { name: "Remove Status filter" }).click();
  await expect(bar).toBeVisible();
  await page.getByRole("button", { name: "Remove Priority filter" }).click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Filter" })).toBeFocused();

  expect(errors).toStrictEqual([]);
});

test("many chips wrap across rows in light, dark, and optical themes", async ({
  page,
}) => {
  const errors = browserErrors(page);
  const combos = [
    [
      "theme:system;mode:light;language:en-US",
      { dark: false, lang: "en-US", light: true, theme: undefined },
      ["Status", "Clear", "is any of"],
    ],
    [
      "theme:system;mode:dark;language:en-US",
      { dark: true, lang: "en-US", light: false, theme: undefined },
      ["Status", "Clear", "is any of"],
    ],
    [
      "theme:slate;mode:dark;language:zh-CN",
      { dark: true, lang: "zh-CN", light: false, theme: "slate" },
      ["Status", "清除", "是任意一项"],
    ],
  ] as const;

  for (const [globals, expected, phrases] of combos) {
    await openStory(page, "blocks-filterbar--many-chips", globals);
    await expect
      .poll(() =>
        page.evaluate(() => ({
          dark: document.documentElement.classList.contains("dark"),
          lang: document.documentElement.lang,
          light: document.documentElement.classList.contains("light"),
          theme: document.documentElement.dataset.theme,
        }))
      )
      .toStrictEqual(expected);

    await expect(page.locator('[data-slot="filter-chip"]')).toHaveCount(4);
    const rowTops = await page
      .locator('[data-slot="filter-chip"]')
      .evaluateAll((chips) => [
        ...new Set(
          chips.map((chip) => Math.round(chip.getBoundingClientRect().top))
        ),
      ]);
    expect(rowTops.length, globals).toBeGreaterThan(1);
    for (const phrase of phrases) {
      expect(
        (await page.locator("#storybook-root").textContent()) ?? "",
        globals
      ).toContain(phrase);
    }
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth
      )
    ).toBe(true);
  }

  expect(errors).toStrictEqual([]);
});
