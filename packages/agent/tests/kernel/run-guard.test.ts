import {
  DEFAULT_RUN_GUARD_SETTINGS,
  resolveRunGuardConfig,
} from "@workspace/agent-client";
import type { LanguageModelUsage } from "ai";
import { describe, expect, it } from "vitest";

import {
  computeEquivalentTokens,
  createDefaultRunGuard,
} from "../../src/kernel/run-guard";
import type { RunGuardToolObservation } from "../../src/kernel/run-guard";

function makeUsage(input: {
  inputTokens?: number;
  outputTokens?: number;
  noCacheTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}): LanguageModelUsage {
  const hasDetails =
    input.noCacheTokens !== undefined ||
    input.cacheReadTokens !== undefined ||
    input.cacheWriteTokens !== undefined;
  return {
    inputTokens: input.inputTokens ?? 0,
    outputTokens: input.outputTokens ?? 0,
    totalTokens: (input.inputTokens ?? 0) + (input.outputTokens ?? 0),
    inputTokenDetails: hasDetails
      ? {
          noCacheTokens: input.noCacheTokens,
          cacheReadTokens: input.cacheReadTokens,
          cacheWriteTokens: input.cacheWriteTokens,
        }
      : {
          noCacheTokens: undefined,
          cacheReadTokens: undefined,
          cacheWriteTokens: undefined,
        },
    outputTokenDetails: {
      textTokens: undefined,
      reasoningTokens: undefined,
    },
  };
}

const tinyUsage = makeUsage({ inputTokens: 100, outputTokens: 20 });

const editStep = (n: number): RunGuardToolObservation => ({
  toolName: "edit-file",
  input: { path: "a.ts", oldText: String(n), newText: String(n + 1) },
  outcome: "result",
});

describe(computeEquivalentTokens, () => {
  it("discounts cached input and weights cache write and output", () => {
    const usage = makeUsage({
      inputTokens: 111_000,
      noCacheTokens: 10_000,
      cacheReadTokens: 100_000,
      cacheWriteTokens: 1000,
      outputTokens: 2000,
    });

    expect(computeEquivalentTokens(usage)).toBe(29_250);
  });

  it("falls back to input * 1 + output * 4 when cache details are absent", () => {
    const usage = makeUsage({
      inputTokens: 4000,
      outputTokens: 500,
    });

    expect(computeEquivalentTokens(usage)).toBe(6000);
  });

  it("derives uncached input from total input when noCacheTokens is omitted", () => {
    const usage = makeUsage({
      inputTokens: 100_000,
      cacheReadTokens: 80_000,
      cacheWriteTokens: 10_000,
      outputTokens: 1000,
    });

    // uncached = 10k, cacheRead = 8k, cacheWrite = 12.5k, output = 4k -> 34.5k
    expect(computeEquivalentTokens(usage)).toBe(34_500);
  });
});

describe(resolveRunGuardConfig, () => {
  it("applies Global -> Bot -> Automation cascade with explicit null overrides", () => {
    expect({
      mainDefault: resolveRunGuardConfig({ sessionKind: "main" }),
      automationBotOverride: resolveRunGuardConfig({
        sessionKind: "automation",
        global: { automationBudgetTokens: 400_000 },
        bot: { automationBudgetTokens: 250_000 },
      }),
      automationOwnOverride: resolveRunGuardConfig({
        sessionKind: "automation",
        global: { automationBudgetTokens: 400_000 },
        bot: { automationBudgetTokens: 250_000 },
        automation: { budgetTokens: 180_000 },
      }),
      automationUnlimited: resolveRunGuardConfig({
        sessionKind: "automation",
        global: { automationBudgetTokens: 400_000 },
        bot: { automationBudgetTokens: 250_000 },
        automation: { budgetTokens: null },
      }),
      subagentBotOverride: resolveRunGuardConfig({
        sessionKind: "subagent",
        global: { subagentBudgetTokens: 200_000 },
        bot: { subagentBudgetTokens: 120_000 },
      }),
    }).toStrictEqual({
      mainDefault: {
        budgetTokens: DEFAULT_RUN_GUARD_SETTINGS.mainBudgetTokens,
        maxStepsFuse: DEFAULT_RUN_GUARD_SETTINGS.maxStepsFuse,
      },
      automationBotOverride: {
        budgetTokens: 250_000,
        maxStepsFuse: 500,
      },
      automationOwnOverride: {
        budgetTokens: 180_000,
        maxStepsFuse: 500,
      },
      automationUnlimited: {
        budgetTokens: null,
        maxStepsFuse: 500,
      },
      subagentBotOverride: {
        budgetTokens: 120_000,
        maxStepsFuse: 500,
      },
    });
  });
});

describe(createDefaultRunGuard, () => {
  it("nudges once then interrupts on exact repeated tool call (pattern 1)", () => {
    const guard = createDefaultRunGuard({
      budgetTokens: null,
      maxStepsFuse: 500,
    });
    const repeated: RunGuardToolObservation = {
      toolName: "read-file",
      input: { path: "src/a.ts", limit: 20, offset: 1 },
      outcome: "result",
      outputSummary: "same",
    };

    const actions = [
      guard.onStep({ usage: tinyUsage, toolCalls: [repeated] }),
      guard.onStep({
        usage: tinyUsage,
        toolCalls: [
          {
            ...repeated,
            input: { offset: 1, path: "src/a.ts", limit: 20 },
          },
        ],
      }),
      guard.onStep({ usage: tinyUsage, toolCalls: [repeated] }),
      guard.onStep({ usage: tinyUsage, toolCalls: [repeated] }),
    ];

    expect(actions[0]).toMatchObject({ action: "continue" });
    expect(actions[1]).toMatchObject({ action: "continue" });
    expect(actions[2]).toMatchObject({ action: "nudge", reason: "loop" });
    expect(actions[3]).toMatchObject({ action: "interrupt", reason: "loop" });
  });

  it("catches identical error signature repeated 3 times even with edits in between (pattern 2)", () => {
    const guard = createDefaultRunGuard({
      budgetTokens: null,
      maxStepsFuse: 500,
    });
    const failingTest: RunGuardToolObservation = {
      toolName: "bash",
      input: { command: "pnpm test" },
      outcome: "error",
      errorText: "AssertionError: expected 200 to be 401 at line 42",
    };
    const seq = [
      guard.onStep({ usage: tinyUsage, toolCalls: [failingTest] }),
      guard.onStep({ usage: tinyUsage, toolCalls: [editStep(1)] }),
      guard.onStep({ usage: tinyUsage, toolCalls: [failingTest] }),
      guard.onStep({ usage: tinyUsage, toolCalls: [editStep(2)] }),
      guard.onStep({ usage: tinyUsage, toolCalls: [failingTest] }),
      guard.onStep({ usage: tinyUsage, toolCalls: [editStep(3)] }),
      guard.onStep({ usage: tinyUsage, toolCalls: [failingTest] }),
    ];

    expect(seq.map((item) => item.action)).toStrictEqual([
      "continue",
      "continue",
      "continue",
      "continue",
      "nudge",
      "continue",
      "interrupt",
    ]);
    expect(seq[6]).toMatchObject({ action: "interrupt", reason: "loop" });
  });

  it("catches A -> B -> A -> B ping-pong with no state change (pattern 3)", () => {
    const guard = createDefaultRunGuard({
      budgetTokens: null,
      maxStepsFuse: 500,
    });
    const callA: RunGuardToolObservation = {
      toolName: "edit-file",
      input: { path: "x.ts", oldText: "foo", newText: "bar" },
      outcome: "result",
      outputSummary: "ok",
    };
    const callB: RunGuardToolObservation = {
      toolName: "edit-file",
      input: { path: "x.ts", oldText: "bar", newText: "foo" },
      outcome: "result",
      outputSummary: "ok",
    };

    const actions = [
      guard.onStep({ usage: tinyUsage, toolCalls: [callA] }).action,
      guard.onStep({ usage: tinyUsage, toolCalls: [callB] }).action,
      guard.onStep({ usage: tinyUsage, toolCalls: [callA] }).action,
      guard.onStep({ usage: tinyUsage, toolCalls: [callB] }).action,
      guard.onStep({ usage: tinyUsage, toolCalls: [callA] }).action,
    ];

    expect(actions).toStrictEqual([
      "continue",
      "continue",
      "continue",
      "nudge",
      "interrupt",
    ]);
  });

  it("catches 5 consecutive all-fail tool steps (pattern 4)", () => {
    const guard = createDefaultRunGuard({
      budgetTokens: null,
      maxStepsFuse: 500,
    });
    const decisions = [];

    for (let i = 1; i <= 6; i += 1) {
      decisions.push(
        guard.onStep({
          usage: tinyUsage,
          toolCalls: [
            {
              toolName: `tool-${i}`,
              input: { i },
              outcome: "error",
              errorText: `distinct error ${i}`,
            },
          ],
        })
      );
    }

    expect(decisions.map((decision) => decision.action)).toStrictEqual([
      "continue",
      "continue",
      "continue",
      "continue",
      "nudge",
      "interrupt",
    ]);
    expect(decisions[5]).toMatchObject({ action: "interrupt", reason: "loop" });
  });

  it("does not false-trigger on 20 varied read calls or changing test errors", () => {
    const guard = createDefaultRunGuard({
      budgetTokens: null,
      maxStepsFuse: 500,
    });
    const actions: string[] = [];

    for (let i = 0; i < 20; i += 1) {
      actions.push(
        guard.onStep({
          usage: tinyUsage,
          toolCalls: [
            {
              toolName: "read-file",
              input: { path: `src/file-${i}.ts` },
              outcome: "result",
              outputSummary: `content-${i}`,
            },
          ],
        }).action
      );
    }

    for (let i = 0; i < 4; i += 1) {
      actions.push(
        guard.onStep({
          usage: tinyUsage,
          toolCalls: [
            {
              toolName: "bash",
              input: { command: "pnpm test" },
              outcome: "error",
              errorText: `Error #${i}: different module failed`,
            },
          ],
        }).action
      );
      actions.push(
        guard.onStep({
          usage: tinyUsage,
          toolCalls: [
            {
              toolName: "edit-file",
              input: { path: `src/mod-${i}.ts` },
              outcome: "result",
              outputSummary: "ok",
            },
          ],
        }).action
      );
    }

    expect(actions.every((action) => action === "continue")).toBeTruthy();
  });

  it("interrupts on Equivalent Tokens budget while discounting cached input", () => {
    const guard = createDefaultRunGuard({
      budgetTokens: 50_000,
      maxStepsFuse: 500,
    });
    const heavyCached = makeUsage({
      inputTokens: 101_000,
      noCacheTokens: 1000,
      cacheReadTokens: 100_000,
      outputTokens: 500,
    });
    const decisions = [0, 1, 2, 3].map((i) =>
      guard.onStep({
        usage: heavyCached,
        toolCalls: [{ toolName: "read-file", input: { i }, outcome: "result" }],
      })
    );

    expect(decisions.map((decision) => decision.action)).toStrictEqual([
      "continue",
      "continue",
      "continue",
      "interrupt",
    ]);
    expect(decisions[3]).toMatchObject({
      action: "interrupt",
      reason: "budget",
    });
  });

  it("interrupts when step safety fuse is reached", () => {
    const guard = createDefaultRunGuard({
      budgetTokens: null,
      maxStepsFuse: 3,
    });
    const decisions = [1, 2, 3].map((i) =>
      guard.onStep({
        usage: tinyUsage,
        toolCalls: [{ toolName: "read-file", input: { i }, outcome: "result" }],
      })
    );

    expect(decisions.map((decision) => decision.action)).toStrictEqual([
      "continue",
      "continue",
      "interrupt",
    ]);
    expect(decisions[2]).toMatchObject({
      action: "interrupt",
      reason: "step_fuse",
    });
  });

  it("resets prior loop warning after 3 clean recovery steps and counts denied steps as non-progress", () => {
    const guard = createDefaultRunGuard({
      budgetTokens: null,
      maxStepsFuse: 500,
    });
    const repeated: RunGuardToolObservation = {
      toolName: "read-file",
      input: { path: "src/a.ts" },
      outcome: "result",
      outputSummary: "same",
    };

    // First repeat nudges, then 3 varied successful steps clear loopWarned.
    guard.onStep({ usage: tinyUsage, toolCalls: [repeated] });
    guard.onStep({ usage: tinyUsage, toolCalls: [repeated] });
    const firstNudge = guard.onStep({
      usage: tinyUsage,
      toolCalls: [repeated],
    });
    guard.onStep({ usage: tinyUsage, toolCalls: [editStep(1)] });
    guard.onStep({ usage: tinyUsage, toolCalls: [editStep(2)] });
    guard.onStep({ usage: tinyUsage, toolCalls: [editStep(3)] });

    // A later distinct loop starts at nudge again rather than immediate interrupt.
    const repeatB: RunGuardToolObservation = {
      toolName: "read-file",
      input: { path: "src/b.ts" },
      outcome: "result",
      outputSummary: "b",
    };
    guard.onStep({ usage: tinyUsage, toolCalls: [repeatB] });
    guard.onStep({ usage: tinyUsage, toolCalls: [repeatB] });
    const secondNudge = guard.onStep({
      usage: tinyUsage,
      toolCalls: [repeatB],
    });

    // Denied calls do not reset the consecutive failure streak.
    const deniedGuard = createDefaultRunGuard({
      budgetTokens: null,
      maxStepsFuse: 500,
    });
    const deniedActions = [1, 2, 3, 4, 5].map(
      (i) =>
        deniedGuard.onStep({
          usage: tinyUsage,
          toolCalls: [
            {
              toolName: `tool-${i}`,
              input: { i },
              outcome: "denied",
              errorText: `denied-${i}`,
            },
          ],
        }).action
    );

    expect({
      firstNudge: firstNudge.action,
      secondNudge: secondNudge.action,
      deniedActions,
    }).toStrictEqual({
      firstNudge: "nudge",
      secondNudge: "nudge",
      deniedActions: ["continue", "continue", "continue", "continue", "nudge"],
    });
  });
});
