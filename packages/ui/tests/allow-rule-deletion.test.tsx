import type { AllowRule } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import { BotAllowRulesSection } from "../src/blocks/bots/bot-runtime-section";
import { ProjectAllowRulesField } from "../src/blocks/projects/project-dialog";
import "../src/i18n";

const savedRules: AllowRule[] = [
  { command: "git status", cwd: "/repo", kind: "command", tool: "bash" },
  { kind: "tool", toolName: "web-fetch" },
];

const removeControlCount = (html: string): number =>
  html.split('aria-label="Remove Allow Rule').length - 1;

describe(ProjectAllowRulesField, () => {
  test("renders each saved Allow Rule with a Remove control", () => {
    const html = renderToStaticMarkup(
      <ProjectAllowRulesField
        disabled={false}
        onChange={vi.fn<(rules: AllowRule[]) => void>()}
        rules={savedRules}
      />
    );

    expect(html).toContain("Project Allow Rules");
    expect(html).toContain("git status");
    expect(html).toContain("web-fetch");
    expect(removeControlCount(html)).toBe(savedRules.length);
    expect(html).toContain(
      'aria-label="Remove Allow Rule git status, in /repo"'
    );
  });
});

describe(BotAllowRulesSection, () => {
  test("renders each saved Allow Rule with a Remove control", () => {
    const html = renderToStaticMarkup(
      <BotAllowRulesSection
        disabled={false}
        onChange={vi.fn<(rules: AllowRule[]) => void>()}
        rules={savedRules}
      />
    );

    expect(html).toContain("Bot Allow Rules");
    expect(html).toContain("git status");
    expect(html).toContain("web-fetch");
    expect(removeControlCount(html)).toBe(savedRules.length);
    expect(html).toContain(
      'aria-label="Remove Allow Rule git status, in /repo"'
    );
  });
});
