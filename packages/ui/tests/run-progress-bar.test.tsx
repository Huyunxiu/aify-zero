import type { RunProgressSnapshot } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "vitest";

import { RunProgressBar } from "../src/blocks/background-activity/run-progress-bar";
import { i18n } from "../src/i18n";

const ruleSnapshot: RunProgressSnapshot = {
  phase: "active",
  summary: "Running tests",
  summaryRule: { category: "test" },
  completed: 2,
  total: 4,
  source: "rules",
  revision: 2,
  updatedAt: 1_700_000_000_000,
  items: [
    {
      id: "explore:runner.ts",
      label: "Inspecting runner.ts",
      status: "done",
      rule: { category: "explore", target: "runner.ts" },
    },
    {
      id: "edit:dock.tsx",
      label: "Editing dock.tsx",
      status: "failed",
      rule: { category: "edit", target: "dock.tsx" },
    },
    {
      id: "test:vp test",
      label: "Running tests",
      status: "in_progress",
      rule: { category: "test" },
    },
    {
      id: "command:vp check",
      label: "Running vp check",
      status: "pending",
      rule: { category: "command", target: "vp check" },
    },
  ],
};

describe(RunProgressBar, () => {
  afterEach(async () => {
    await i18n.changeLanguage("en-US");
  });

  test("renders collapsed single-line ratio and summary by default", async () => {
    await i18n.changeLanguage("en-US");
    const markup = renderToStaticMarkup(
      <RunProgressBar progress={ruleSnapshot} />
    );

    expect({
      hasPart: markup.includes('data-part="run-progress"'),
      collapsed: markup.includes('aria-expanded="false"'),
      hasPrefix: markup.includes("Run progress:"),
      hasRatio: markup.includes("2/4"),
      hasSummary: markup.includes("Running tests"),
      hasList: markup.includes("<ul"),
    }).toStrictEqual({
      hasPart: true,
      collapsed: true,
      hasPrefix: true,
      hasRatio: true,
      hasSummary: true,
      hasList: false,
    });
  });

  test("renders model labels and targetless rules without replacing button text with aria-label", async () => {
    await i18n.changeLanguage("en-US");
    const markup = renderToStaticMarkup(
      <RunProgressBar
        defaultExpanded
        progress={{
          phase: "active",
          summary: "Auditing schema",
          completed: 1,
          total: 2,
          source: "model",
          revision: 1,
          updatedAt: 1000,
          items: [
            { id: "1", label: "Auditing schema", status: "in_progress" },
            {
              id: "2",
              label: "Inspecting workspace",
              status: "pending",
              rule: { category: "explore" },
            },
          ],
        }}
      />
    );

    const buttonMarkup = markup.slice(markup.indexOf("<button"));
    expect({
      hasSummary: markup.includes("Auditing schema"),
      hasGenericRule: markup.includes("Inspecting workspace"),
      buttonHasAriaLabel: buttonMarkup.includes("aria-label="),
    }).toStrictEqual({
      hasSummary: true,
      hasGenericRule: true,
      buttonHasAriaLabel: false,
    });
  });

  test("renders expanded items with accessible status words and zh-CN rule localization", async () => {
    await i18n.changeLanguage("zh-CN");
    const markup = renderToStaticMarkup(
      <RunProgressBar defaultExpanded progress={ruleSnapshot} />
    );

    expect(markup).toContain('aria-expanded="true"');
    expect(markup).toContain("<ul");
    const expectedTokens = [
      "正在运行测试",
      "正在查看 runner.ts",
      "正在修改 dock.tsx",
      "已完成",
      "进行中",
      "失败",
      "待处理",
    ];
    expect(
      expectedTokens.filter((token) => !markup.includes(token))
    ).toStrictEqual([]);
  });
});
