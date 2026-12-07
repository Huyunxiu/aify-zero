import type { SystemNoticeLabelKey } from "@workspace/ui/blocks/user-message";

/** The final state a notice reports. It selects the icon and the state word. */
export type NoticeState = "completed" | "failed" | "fired";

/**
 * One completion notice, plus the two assistant messages that surround it in the
 * record. `text` is the exact notice body, because the dialog must show it without
 * a rewrite.
 */
export type NoticeSample = {
  readonly id: string;
  readonly labelKey: SystemNoticeLabelKey;
  /** The command a job ran, or the name a subagent or timer carries. */
  readonly command?: string;
  /** The one line the marker shows when the row is narrow. */
  readonly summary: string;
  readonly state: NoticeState;
  readonly time: string;
  readonly text: string;
  /** The output section alone. Absent when the notice holds no output. */
  readonly output?: string;
};

export type NoticeGroup = {
  readonly id: string;
  readonly before: string;
  readonly notice: NoticeSample;
  readonly after: string;
};

/**
 * A build log near the 2 KB inline limit. It is long enough that the row must
 * truncate and the dialog must scroll.
 */
const LONG_OUTPUT = [
  "> aify-zero@0.0.0 build",
  "> vp run -r build",
  "",
  "@workspace/agent build$ tsdown",
  "ℹ entry: src/index.ts",
  "ℹ format: esm",
  "ℹ cleaning dist",
  "ℹ building...",
  "✔ Build complete in 1.2s",
  "",
  "@workspace/agent-client build$ tsdown",
  "ℹ entry: src/index.ts",
  "ℹ format: esm",
  "ℹ cleaning dist",
  "ℹ building...",
  "✔ Build complete in 0.6s",
  "",
  "@workspace/shared build$ tsdown",
  "ℹ entry: src/index.ts",
  "ℹ format: esm",
  "ℹ cleaning dist",
  "ℹ building...",
  "✔ Build complete in 0.4s",
  "",
  "@workspace/ui build$ tsdown",
  "ℹ entry: src/index.ts",
  "ℹ format: esm",
  "ℹ cleaning dist",
  "ℹ building...",
  "✔ Build complete in 1.8s",
  "",
  "apps/web build$ vite build",
  "vite v7.1.4 building for production...",
  "transforming (312) src/main.tsx",
  "✓ 312 modules transformed.",
  "dist/index.html                          0.62 kB │ gzip:   0.38 kB",
  "dist/assets/index-Dc7aB2eF.css          48.31 kB │ gzip:   7.92 kB",
  "dist/assets/index-A1b2C3d4.js          512.44 kB │ gzip: 164.20 kB",
  "dist/assets/markdown-B5e6F7a8.js        88.17 kB │ gzip:  31.05 kB",
  "dist/assets/terminal-C9d0E1f2.js        64.08 kB │ gzip:  22.41 kB",
  "dist/assets/tree-A3b4C5d6.js            41.29 kB │ gzip:  14.88 kB",
  "",
  "(!) Some chunks are larger than 500 kB after minification. Consider:",
  "- Using dynamic import() to code-split the application",
  "- Use build.rollupOptions.output.manualChunks to improve chunking",
  "- Adjust chunk size limit for this warning via build.chunkSizeWarningLimit.",
  "✓ built in 3.42s",
].join("\n");

const LINT_OUTPUT = [
  "> aify-zero@0.0.0 lint",
  "> vp check",
  "",
  "packages/ui/src/blocks/user-message.tsx:146:7  error  Unexpected label  jsx-a11y/label-has-associated-control",
  "packages/ui/src/blocks/user-message.tsx:173:9  error  Missing key       react/jsx-key",
  "",
  "✖ 2 problems (2 errors, 0 warnings)",
].join("\n");

/**
 * Five real shapes of a notice: short, long, failed, subagent, and timer. The
 * first three are jobs; the last two carry their own marker labels.
 */
export const NOTICE_GROUPS: readonly NoticeGroup[] = [
  {
    id: "short",
    before:
      "I started the test suite in the background. It will report when it finishes.",
    notice: {
      id: "short",
      labelKey: "jobNotice.marker",
      command: "pnpm test",
      summary: "pnpm test finished",
      state: "completed",
      time: "14:32",
      text: "background job bash-6f1c2a9d4e07 (bash: pnpm test) finished [status: completed, exit code: 0].",
    },
    after:
      "The suite finished with no failures. I will read the two changed files next.",
  },
  {
    id: "long",
    before:
      "The build is running in the background. Its output is long, so the notice keeps only the summary inline.",
    notice: {
      id: "long",
      labelKey: "jobNotice.marker",
      command: "pnpm build",
      summary: "pnpm build finished",
      state: "completed",
      time: "14:35",
      text: `background job bash-2b7e41c9f0a3 (bash: pnpm build) finished [status: completed, exit code: 0].\nOutput:\n${LONG_OUTPUT}`,
      output: LONG_OUTPUT,
    },
    after:
      "The build completed. The bundle is in dist, and the next step is to read the size report.",
  },
  {
    id: "failed",
    before:
      "I started the type check in the background while I read the failing test.",
    notice: {
      id: "failed",
      labelKey: "jobNotice.marker",
      command: "pnpm lint",
      summary: "pnpm lint finished",
      state: "failed",
      time: "14:38",
      text: `background job bash-9c4d1e7a2f68 (bash: pnpm lint) finished [status: failed, exit code: 1].\nOutput:\n${LINT_OUTPUT}`,
      output: LINT_OUTPUT,
    },
    after:
      "The lint run failed on two rules. I will fix both and run it again.",
  },
  {
    id: "subagent",
    before:
      "I handed the component survey to a subagent. It will report its result here.",
    notice: {
      id: "subagent",
      labelKey: "subagentNotice.marker",
      summary: "Survey notice components",
      state: "completed",
      time: "14:41",
      text: 'subagent "Survey notice components" (explore) settled: done\n\nIt found three components that draw a notice. The separator matches this one best.',
    },
    after:
      "The subagent found three places that draw a notice. I will compare them with this marker.",
  },
  {
    id: "timer",
    before:
      "I set a timer for 15 minutes. The session will wake when it fires.",
    notice: {
      id: "timer",
      labelKey: "timerNotice.marker",
      summary: "Check the build",
      state: "fired",
      time: "14:44",
      text: "timer timer-1 fired. You set it 15 minutes ago: check the build. Continue the work it was set for.",
    },
    after: "The timer fired. I will check the build result now.",
  },
];
