import { emptyBranchMetrics } from "@workspace/agent-client";
import type {
  AllowRule,
  ApprovalRequestDescriptor,
} from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import { AllowRulesList } from "../src/blocks/allow-rules-list";
import {
  ApprovalActions,
  approvalAnswer,
} from "../src/blocks/approval-actions";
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

const makeCommandDescriptor = (
  command: string,
  persistentScope: "project" | "bot"
): ApprovalRequestDescriptor => ({
  suggestion: {
    rule: {
      kind: "command",
      tool: "bash",
      command,
      cwd: "/repo",
    },
    persistentScope,
  },
});

const makeDescriptor = (
  persistentScope: "project" | "bot"
): ApprovalRequestDescriptor =>
  makeCommandDescriptor("git status", persistentScope);

describe(ApprovalActions, () => {
  test("renders explicit project scope copy alongside approve, session, and deny", () => {
    const html = renderToStaticMarkup(
      <ApprovalActions
        descriptor={makeDescriptor("project")}
        onRespond={vi.fn<() => void>()}
      />
    );

    expect(html).toContain(">Approve once<");
    expect(html).toContain("Always allow this exact command in this session");
    expect(html).toContain("Always allow this exact command in this project");
    expect(html).not.toContain("in this Bot");
    expect(html).toContain(">Deny<");
  });

  test("shows the directory of an exact command rule", () => {
    const html = renderToStaticMarkup(
      <ApprovalActions
        descriptor={makeDescriptor("project")}
        onRespond={vi.fn<() => void>()}
      />
    );

    expect(html).toContain("Runs in: /repo");
    expect(html).toContain("git status");
  });

  test("shows the full command instead of truncating it", () => {
    const command = `pnpm test ${"a".repeat(90)}`;
    const html = renderToStaticMarkup(
      <ApprovalActions
        descriptor={makeCommandDescriptor(command, "project")}
        onRespond={vi.fn<() => void>()}
      />
    );

    expect(html).toContain(command);
    expect(html).not.toContain("…");
    expect(/<pre[^>]*title=/u.exec(html)).toBeNull();
  });

  test("shows the full command on several lines", () => {
    const command = "pnpm lint &&\npnpm test";
    const html = renderToStaticMarkup(
      <ApprovalActions
        descriptor={makeCommandDescriptor(command, "bot")}
        onRespond={vi.fn<() => void>()}
      />
    );

    expect(html).toContain("pnpm lint &amp;&amp;\npnpm test");
  });

  test("renders explicit Bot scope copy when persistentScope is bot", () => {
    const html = renderToStaticMarkup(
      <ApprovalActions
        descriptor={makeDescriptor("bot")}
        onRespond={vi.fn<() => void>()}
      />
    );

    expect(html).toContain("Always allow this exact command in this session");
    expect(html).toContain("Always allow this exact command in this Bot");
    expect(html).not.toContain("in this project");
  });

  test("never offers an all-shell trust", () => {
    const html = renderToStaticMarkup(
      <ApprovalActions
        descriptor={{
          suggestion: {
            rule: { kind: "tool", toolName: "bash" },
            persistentScope: "project",
          },
        }}
        onRespond={vi.fn<() => void>()}
      />
    );

    expect(html).toContain(">Approve once<");
    expect(html).not.toContain("Always allow");
  });

  test("omits Allow Rule actions when no suggestion exists and displays judge reason", () => {
    const html = renderToStaticMarkup(
      <ApprovalActions
        onRespond={vi.fn<() => void>()}
        requestReason="Circuit breaker paused after 3 judge denials."
      />
    );

    expect(html).toContain("Circuit breaker paused after 3 judge denials.");
    expect(html).toContain(">Approve once<");
    expect(html).toContain(">Deny<");
    expect(html).not.toContain("Always allow");
  });

  test("names the breaker without repeating the judge reason", () => {
    const html = renderToStaticMarkup(
      <ApprovalActions
        descriptor={{ judgeEscalation: "circuit-breaker" }}
        onRespond={vi.fn<() => void>()}
      />
    );
    const errorHtml = renderToStaticMarkup(
      <ApprovalActions
        descriptor={{ judgeEscalation: "error" }}
        onRespond={vi.fn<() => void>()}
        requestReason="Auto approval judge unavailable: timeout"
      />
    );

    expect(html).toContain("reached the refusal limit");
    // The error reason is shown by requestReason; the generic breaker note must
    // not repeat "the judge is unavailable".
    expect(errorHtml).toContain("Auto approval judge unavailable: timeout");
    expect(errorHtml).not.toContain("refusal limit");
    expect(errorHtml).not.toContain("Approval Judge is unavailable");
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

describe(approvalAnswer, () => {
  test("sends the session action with a session scope and the persistent one with its own scope", () => {
    expect(approvalAnswer("approve-once")).toStrictEqual({ approved: true });
    expect(approvalAnswer("allow-session")).toStrictEqual({
      approved: true,
      answer: { allowRuleScope: "session" },
    });
    expect(
      approvalAnswer("allow-persistent", { persistentScope: "project" })
    ).toStrictEqual({
      approved: true,
      answer: { allowRuleScope: "project" },
    });
    expect(
      approvalAnswer("allow-persistent", { persistentScope: "bot" })
    ).toStrictEqual({ approved: true, answer: { allowRuleScope: "bot" } });
  });

  test("carries the guidance on a deny and nothing else", () => {
    expect(
      approvalAnswer("deny", { reason: "  use the staging branch  " })
    ).toStrictEqual({
      approved: false,
      answer: { reason: "use the staging branch" },
    });
    expect(approvalAnswer("deny")).toStrictEqual({ approved: false });
    expect(approvalAnswer("deny", { reason: "   " })).toStrictEqual({
      approved: false,
    });
  });

  test("refuses a persistent answer with no scope", () => {
    expect(() => approvalAnswer("allow-persistent")).toThrow(
      "a persistent Allow Rule answer needs its scope"
    );
  });
});
