import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

const STORYBOOK_ORIGIN =
  process.env.STORYBOOK_ORIGIN ?? "http://127.0.0.1:6006";

type StorybookIndex = {
  readonly entries: Record<
    string,
    {
      readonly id: string;
      readonly tags?: readonly string[];
      readonly type: string;
    }
  >;
};

type StoryFinished = {
  readonly status?: string;
  readonly storyId?: string;
};

const browserErrors = (page: Page): string[] => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  return errors;
};

const watchStoryFinished = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    type ChannelsModule = {
      readonly getChannel?: () =>
        | {
            on: (event: string, listener: (payload: unknown) => void) => void;
          }
        | undefined;
    };
    const state: { result: StoryFinished | undefined } = {
      result: undefined,
    };
    (
      globalThis as unknown as {
        __storybookSmoke?: typeof state;
      }
    ).__storybookSmoke = state;
    const timer = window.setInterval(() => {
      const module = (
        globalThis as unknown as {
          __STORYBOOK_MODULE_CHANNELS__?: ChannelsModule;
        }
      ).__STORYBOOK_MODULE_CHANNELS__;
      const channel = module?.getChannel?.();
      if (channel === undefined) {
        return;
      }
      window.clearInterval(timer);
      channel.on("storyFinished", (payload) => {
        state.result = payload as StoryFinished;
      });
    }, 10);
  });
};

test("every story with a play function finishes without browser errors", async ({
  page,
}) => {
  const response = await page.request.get(`${STORYBOOK_ORIGIN}/index.json`);
  expect(response.ok()).toBe(true);
  const index = (await response.json()) as StorybookIndex;
  const stories = Object.values(index.entries).filter(
    (entry) =>
      entry.type === "story" && entry.tags?.includes("play-fn") === true
  );
  expect(stories.length).toBeGreaterThan(0);

  await watchStoryFinished(page);
  const errors = browserErrors(page);
  for (const story of stories) {
    errors.length = 0;
    await page.goto(
      `${STORYBOOK_ORIGIN}/iframe.html?id=${story.id}&viewMode=story`,
      { waitUntil: "load" }
    );
    await expect(page.locator("#storybook-root")).not.toBeEmpty();
    await page.waitForFunction(
      () =>
        (
          globalThis as unknown as {
            __storybookSmoke?: { result?: unknown };
          }
        ).__storybookSmoke?.result !== undefined,
      undefined,
      { timeout: 30_000 }
    );
    const result = await page.evaluate(
      () =>
        (
          globalThis as unknown as {
            __storybookSmoke?: { result?: StoryFinished };
          }
        ).__storybookSmoke?.result
    );
    expect(result?.status, story.id).toBe("success");
    expect(errors, story.id).toStrictEqual([]);
  }
});
