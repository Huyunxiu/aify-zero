import { emptyBranchMetrics } from "@workspace/agent-client";
import type { AllowRule } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import { AllowRulesList } from "../src/blocks/approval/allow-rules-list";
import { ApprovalPolicySelect } from "../src/blocks/approval/approval-policy-select";
import { BackgroundActivityProvider } from "../src/blocks/background-activity/context";
import { createComposerDraft } from "../src/blocks/composer/composer-draft";
import "../src/i18n";
import { SessionComposer } from "../src/blocks/composer/session-composer";
import {
  commands,
  emptyActivity,
  modelOption,
  noop,
  project,
  skills,
} from "./support/session-composer-fixtures";

describe(AllowRulesList, () => {
  test("renders formatted rules", () => {
    const rules: AllowRule[] = [
      {
        kind: "command",
        tool: "bash",
        command: "git status",
        cwd: "/repo",
      },
      { kind: "tool", toolName: "bash" },
      { kind: "host", tool: "web-fetch", host: "example.com" },
    ];
    const filledHtml = renderToStaticMarkup(
      <AllowRulesList onChange={vi.fn<() => void>()} rules={rules} />
    );

    expect(filledHtml).toContain("git status");
    expect(filledHtml).toContain("in /repo");
    expect(filledHtml).toContain("All bash");
    expect(filledHtml).toContain("web-fetch (example.com)");
    expect(filledHtml).toContain("Clear all");
  });

  test("renders the empty state", () => {
    const emptyHtml = renderToStaticMarkup(
      <AllowRulesList onChange={vi.fn<() => void>()} rules={[]} />
    );

    expect(emptyHtml).toContain("No Allow Rules configured.");
  });
});

describe("ApprovalPolicySelect and composer Allow Rules indicator", () => {
  test("displays Auto policy label when selected and renders rule count trigger in composer", () => {
    const policyHtml = renderToStaticMarkup(
      <ApprovalPolicySelect
        approvalPolicy="auto"
        onApprovalPolicyChange={vi.fn<() => void>()}
      />
    );
    const selectedModel = modelOption();
    const composerHtml = renderToStaticMarkup(
      <BackgroundActivityProvider value={emptyActivity()}>
        <SessionComposer
          acceptsImage
          allowRules={[{ kind: "tool", toolName: "web-fetch" }]}
          approvalPolicy="auto"
          commands={commands}
          compactDisabled
          draft={createComposerDraft({
            accept: "image/png",
            maxFileSize: 1024,
            ports: {
              createObjectUrl: () => "blob:test",
              readAsDataUrl: () => Promise.resolve(null),
              revokeObjectUrl: noop,
            },
          })}
          maxTokens={128_000}
          metrics={emptyBranchMetrics()}
          model={selectedModel.ref}
          models={[selectedModel]}
          onAllowRulesChange={vi.fn<() => void>()}
          onApprovalPolicyChange={vi.fn<() => void>()}
          onBusyModeChange={noop}
          onConfigureModel={noop}
          onModelChange={noop}
          onModelEffortChange={noop}
          onProjectChange={noop}
          onQueueCancel={noop}
          onQueueClear={noop}
          onQueueSend={noop}
          onRespond={noop}
          onStop={noop}
          onStopReplyOnly={noop}
          onSubmit={noop}
          pendingMessages={[]}
          projectLocked={false}
          projects={[project()]}
          revisionKey="0"
          showConfiguration
          skills={skills}
          status="ready"
          turns={[]}
          unloadedTurnCount={0}
          usedTokens={0}
        />
      </BackgroundActivityProvider>
    );

    expect(policyHtml).toContain("Auto");
    expect(composerHtml).toContain('aria-label="Allow Rules (1)"');
  });
});
