import { emptyBranchMetrics } from "@workspace/agent-client";
import type {
  AllowRule,
  ApprovalRequestDescriptor,
} from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import { AllowRulesList } from "../src/blocks/allow-rules-list";
import { ApprovalActions } from "../src/blocks/approval-actions";
import { ApprovalPolicySelect } from "../src/blocks/approval-policy-select";
import { SessionComposer } from "../src/blocks/session-composer";
import "../src/i18n";
import { createComposerDraft } from "../src/lib/composer-draft";
import {
  commands,
  emptyActivity,
  modelOption,
  noop,
  project,
  skills,
} from "./support/session-composer-fixtures";

const makeDescriptor = (
  persistentScope: "project" | "bot"
): ApprovalRequestDescriptor => ({
  suggestion: {
    rule: { kind: "command", tool: "bash", tokens: ["git", "status"] },
    label: "git status",
    persistentScope,
  },
});

describe(ApprovalActions, () => {
  test("renders explicit project scope copy alongside approve, session, and deny", () => {
    const html = renderToStaticMarkup(
      <ApprovalActions
        descriptor={makeDescriptor("project")}
        onRespond={vi.fn<() => void>()}
      />
    );

    expect(html).toContain(">Approve<");
    expect(html).toContain(
      "Always allow &#x27;git status&#x27; in this session"
    );
    expect(html).toContain(
      "Always allow &#x27;git status&#x27; in this project"
    );
    expect(html).not.toContain("in this Bot");
    expect(html).toContain(">Deny<");
  });

  test("renders explicit Bot scope copy when persistentScope is bot", () => {
    const html = renderToStaticMarkup(
      <ApprovalActions
        descriptor={makeDescriptor("bot")}
        onRespond={vi.fn<() => void>()}
      />
    );

    expect(html).toContain(
      "Always allow &#x27;git status&#x27; in this session"
    );
    expect(html).toContain("Always allow &#x27;git status&#x27; in this Bot");
    expect(html).not.toContain("in this project");
  });

  test("omits Allow Rule actions when no suggestion exists and displays judge reason", () => {
    const html = renderToStaticMarkup(
      <ApprovalActions
        onRespond={vi.fn<() => void>()}
        requestReason="Circuit breaker paused after 3 judge denials."
      />
    );

    expect(html).toContain("Circuit breaker paused after 3 judge denials.");
    expect(html).toContain(">Approve<");
    expect(html).toContain(">Deny<");
    expect(html).not.toContain("Always allow");
  });

  test("renders settled status badge once answered", () => {
    const approvedHtml = renderToStaticMarkup(
      <ApprovalActions approved onRespond={vi.fn<() => void>()} />
    );
    const deniedHtml = renderToStaticMarkup(
      <ApprovalActions approved={false} onRespond={vi.fn<() => void>()} />
    );

    expect(approvedHtml).toContain("Approved");
    expect(deniedHtml).toContain("Denied");
  });
});

describe(AllowRulesList, () => {
  test("renders formatted rules and empty state", () => {
    const rules: AllowRule[] = [
      { kind: "command", tool: "bash", tokens: ["git", "status"] },
      { kind: "host", tool: "web-fetch", host: "example.com" },
    ];
    const filledHtml = renderToStaticMarkup(
      <AllowRulesList onChange={vi.fn<() => void>()} rules={rules} />
    );
    const emptyHtml = renderToStaticMarkup(
      <AllowRulesList onChange={vi.fn<() => void>()} rules={[]} />
    );

    expect(filledHtml).toContain("git status");
    expect(filledHtml).toContain("web-fetch (example.com)");
    expect(filledHtml).toContain("Clear all");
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
      <SessionComposer
        acceptsImage
        activity={emptyActivity()}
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
    );

    expect(policyHtml).toContain("Auto");
    expect(composerHtml).toContain('aria-label="Allow Rules (1)"');
  });
});
