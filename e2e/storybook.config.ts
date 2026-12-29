import path from "node:path";

import { configurePlaywrightEnv } from "../scripts/playwright-env.js";

configurePlaywrightEnv();

const { defineConfig } = await import("@playwright/test");
const { default: base } = await import("./playwright.config");

export default defineConfig({
  ...base,
  testMatch: /storybook-(desktop-update|filter-bar|play-stories)\.e2e\.ts$/u,
  testIgnore: [],
  webServer: {
    command: "vp run storybook --ci --host 127.0.0.1",
    cwd: path.resolve(import.meta.dirname, ".."),
    url: "http://127.0.0.1:6006/index.json",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
