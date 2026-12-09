import type { BranchMetrics, ContextBreakdown } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { SessionComposer } from "../src/blocks/session-composer";
import type { SessionComposerProps } from "../src/blocks/session-composer";
import { createComposerDraft } from "../src/lib/composer-draft";
import {
  commands,
  defaultEffort,
  emptyActivity,
  modelOption,
  noop,
  project,
  queuedMessages,
  questionnairePart,
  runningActivity,
  skills,
} from "./support/session-composer-fixtures";

/** A Draft built without a browser: the ports are plain functions. */
const draft = (input: { files?: number; text?: string } = {}) => {
  const built = createComposerDraft({
    accept: "image/png,image/jpeg,image/webp",
    maxFileSize: 5 * 1024 * 1024,
    ports: {
      createObjectUrl: () => "blob:fixture",
      readAsDataUrl: () => Promise.resolve(null),
      revokeObjectUrl: noop,
    },
  });

  if (input.text !== undefined) {
    built.setFromEditor({ doc: null, isTextEmpty: false, text: input.text });
  }
  if (input.files !== undefined) {
    built.add(
      Array.from(
        { length: input.files },
        (_value, index) =>
          new File([`image ${index}`], `image-${index}.png`, {
            type: "image/png",
          })
      )
    );
  }

  return built;
};

const metrics = (overrides: Partial<BranchMetrics> = {}): BranchMetrics => ({
  durationMs: 8000,
  modelTimeMs: 6000,
  outputStreamMs: 4000,
  outputTokensPerSecond: 25,
  stepCount: 3,
  ttftCount: 2,
  ttftSumMs: 600,
  toolTimeMs: 2000,
  turnCount: 2,
  usage: {
    inputTokenDetails: {
      cacheReadTokens: 40_000,
      cacheWriteTokens: 5000,
      noCacheTokens: 20_000,
    },
    inputTokens: 65_000,
    outputTokenDetails: { reasoningTokens: 1000, textTokens: 4000 },
    outputTokens: 5000,
    totalTokens: 70_000,
  },
  ...overrides,
});

/** A breakdown a caller already holds, so the gauge never queries. */
const breakdown: ContextBreakdown = {
  categories: [
    {
      items: [{ kind: "baseInstructions", share: 0.4, tokens: 40_000 }],
      key: "systemPrompt",
      share: 0.4,
      tokens: 40_000,
    },
  ],
  totalTokens: 40_000,
};

const props = (
  overrides: Partial<SessionComposerProps> = {}
): SessionComposerProps => ({
  activity: emptyActivity(),
  approvalPolicy: "edit",
  breakdown,
  commands,
  compactDisabled: false,
  draft: draft(),
  maxTokens: 100_000,
  metrics: metrics(),
  model: modelOption().ref,
  modelEffort: defaultEffort,
  models: [modelOption()],
  onApprovalPolicyChange: noop,
  onBusyModeChange: noop,
  onCompact: noop,
  onConfigureModel: noop,
  onModelChange: noop,
  onModelEffortChange: noop,
  onProjectChange: noop,
  onQueueCancel: noop,
  onQueueClear: noop,
  onQueueSend: noop,
  onRespond: noop,
  onSubmit: noop,
  onStop: noop,
  onStopReplyOnly: noop,
  pendingMessages: [],
  projectId: "project-1",
  projectLocked: false,
  projects: [project()],
  revisionKey: "revision-1",
  skills,
  status: "ready",
  turns: [],
  unloadedTurnCount: 0,
  usedTokens: 40_000,
  ...overrides,
});

const text = (html: string): string => html.replaceAll(/<[^>]*>/gu, "");

/** Every snippet the render must include, as one readable failure. */
const missingFrom = (html: string, snippets: readonly string[]): string[] =>
  snippets.filter((snippet) => !html.includes(snippet));

describe("the Session Composer", () => {
  test("draws the footer toolbar of an idle turn", () => {
    const html = renderToStaticMarkup(<SessionComposer {...props()} />);

    expect(
      missingFrom(html, [
        'aria-label="Send"',
        'aria-label="Context window usage"',
        "aify-zero",
        "DeepSeek V4",
        "Edit",
        "40%",
      ])
    ).toStrictEqual([]);
  });

  test("leaves out the controls a busy turn adds", () => {
    const html = renderToStaticMarkup(<SessionComposer {...props()} />);

    expect(html).not.toContain('aria-label="Stop"');
    expect(html).not.toContain('aria-label="Stop options"');
    expect(text(html)).not.toContain("Steer");
    expect(text(html)).not.toContain("Queue");
  });

  test("offers only Stop and its options while a turn runs with an empty Draft", () => {
    const html = renderToStaticMarkup(
      <SessionComposer {...props({ status: "streaming" })} />
    );

    expect(
      missingFrom(html, [
        'aria-label="Context window usage"',
        'aria-label="Stop"',
        'aria-label="Stop options"',
      ])
    ).toStrictEqual([]);

    const absent = [
      'aria-label="Send',
      'aria-label="Queue"',
      'aria-label="Steer"',
      "Queue",
      "Steer",
    ].filter((snippet) => html.includes(snippet));
    expect(absent).toStrictEqual([]);
  });

  test("offers Queue and Steer while a turn runs with a Draft", () => {
    const html = renderToStaticMarkup(
      <SessionComposer
        {...props({
          draft: draft({ text: "Keep the workbench local." }),
          status: "streaming",
        })}
      />
    );

    expect(
      missingFrom(html, [
        'aria-label="Context window usage"',
        'aria-label="Queue"',
        'aria-label="Steer"',
      ])
    ).toStrictEqual([]);

    const visible = text(html);
    expect([
      visible.includes("Queue"),
      visible.includes("Steer"),
    ]).toStrictEqual([true, true]);

    const absent = [
      'aria-label="Stop"',
      'aria-label="Stop options"',
      'aria-label="Send',
    ].filter((snippet) => html.includes(snippet));
    expect(absent).toStrictEqual([]);

    const order = [
      'aria-label="Context window usage"',
      'aria-label="Queue"',
      'aria-label="Steer"',
    ].map((snippet) => html.indexOf(snippet));
    expect(order).toStrictEqual(
      [...order].toSorted((left, right) => left - right)
    );
  });

  test("warns when the Bot's Model no longer resolves", () => {
    const html = renderToStaticMarkup(
      <SessionComposer
        {...props({
          missingModel: { modelId: "deepseek-v4", providerId: "deepseek" },
        })}
      />
    );

    expect(
      missingFrom(html, ['role="alert"', "deepseek/deepseek-v4", "Configure"])
    ).toStrictEqual([]);
  });

  test("shows the queue and the running work above the Composer", () => {
    const html = renderToStaticMarkup(
      <SessionComposer
        {...props({
          activity: runningActivity(),
          pendingMessages: queuedMessages(),
        })}
      />
    );

    expect(
      missingFrom(html, [
        "2 pending",
        "Send now",
        "Waiting",
        "Steering",
        'aria-label="1 subagent"',
        "shell",
      ])
    ).toStrictEqual([]);
  });

  test("gives the Composer's place to a held questionnaire", () => {
    const html = renderToStaticMarkup(
      <SessionComposer
        {...props({ pendingQuestionnaire: questionnairePart() })}
      />
    );

    expect(text(html)).toContain("How should the change land?");
    expect(html).not.toContain('aria-label="Send"');
  });
});
