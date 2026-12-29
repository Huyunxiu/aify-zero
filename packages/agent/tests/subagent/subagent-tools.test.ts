import { describe, expect, test } from "vitest";

import type { Subagents } from "../../src/extensions/capabilities.js";
import { SUBAGENT_DEFINITIONS } from "../../src/subagent/definitions.js";
import type { DelegatableBot } from "../../src/subagent/delegation.js";
import {
  SubagentLimitReachedError,
  SubagentNotFoundError,
  SubagentUnavailableError,
} from "../../src/subagent/errors.js";
import { createCreateSubagentTool } from "../../src/tools/create-subagent.js";
import { createListAgentsTool } from "../../src/tools/list-agents.js";
import { createSendMessageTool } from "../../src/tools/send-message.js";
import { createStopAgentTool } from "../../src/tools/stop-agent.js";

/**
 * The capability as the tools see it. Each test overrides only the answer it is
 * about, so a failing test names the one behaviour it was checking.
 */
const capability = (overrides: Partial<Subagents> = {}): Subagents => ({
  create: () => Promise.resolve({ name: "AGENT-1", sessionId: "child-1" }),
  list: () => Promise.resolve({ running: 0, limit: 8, subagents: [] }),
  handoff: () => Promise.resolve("started"),
  stop: () => Promise.resolve({ stopped: true, dropped: 0 }),
  ...overrides,
});

const createTool = (
  subagents: Subagents,
  delegatableBots: readonly DelegatableBot[] = []
) =>
  createCreateSubagentTool({
    subagents,
    definitions: SUBAGENT_DEFINITIONS,
    delegatableBots,
  });

/** What every one of these tools answers with. */
type Answer = {
  output?: string;
  code?: string;
  metadata?: Record<string, unknown>;
};

/**
 * Run a tool the way the kernel does: it may answer directly or yield, and the
 * last value yielded is the call's result.
 */
const runTool = async (
  definition: object,
  input: Record<string, unknown>
): Promise<Answer> => {
  const { execute } = definition as {
    execute?: (input: unknown, options: unknown) => unknown;
  };
  let result: unknown = await execute?.(input, { toolCallId: "call-1" });

  if (
    result !== null &&
    typeof result === "object" &&
    Symbol.asyncIterator in result
  ) {
    for await (const item of result as AsyncIterable<unknown>) {
      result = item;
    }
  }

  return result as Answer;
};

describe("create-subagent", () => {
  test("answers with the name to reach later, and does not wait for the report", async () => {
    const result = await runTool(createTool(capability()), {
      subagent_type: "explore",
      description: "Find the router",
      prompt: "Find the router.",
    });

    expect(result).toStrictEqual({
      output: "started subagent AGENT-1 (explore)",
      code: "ok",
      metadata: { status: "running", name: "AGENT-1", sessionId: "child-1" },
    });
  });

  test("names the Bot that ran when the call starts a Delegated Bot", async () => {
    const reviewer = {
      id: "bot-reviewer",
      name: "Reviewer",
      description: "Reviews a diff",
    };
    const tool = createTool(
      capability({
        create: () =>
          Promise.resolve({
            name: "AGENT-1",
            sessionId: "child-1",
            delegateBot: {
              id: reviewer.id,
              name: reviewer.name,
              avatarPath: null,
            },
          }),
      }),
      [reviewer]
    );
    const result = await runTool(tool, {
      bot_id: reviewer.id,
      description: "Review the change",
      prompt: "Review it.",
    });

    expect(result.output).toBe(
      "started subagent AGENT-1 (delegated Bot Reviewer)"
    );
    expect(result.metadata).toMatchObject({
      delegateBot: { id: reviewer.id, name: reviewer.name },
    });
  });

  test("names the choices when the type is not one of them", async () => {
    const result = await runTool(createTool(capability()), {
      subagent_type: "reviewer",
      description: "Review",
      prompt: "Review it.",
    });

    expect(result.code).toBe("error");
    expect(result.output).toBe(
      'No subagent named "reviewer". Available: general, explore, plan.'
    );
  });

  test("passes a full session's refusal through as a sentence the model can act on", async () => {
    const result = await runTool(
      createTool(
        capability({
          create: () => Promise.reject(new SubagentLimitReachedError(2)),
        })
      ),
      { subagent_type: "general", description: "Do it", prompt: "Do it." }
    );

    expect(result.code).toBe("error");
    expect(result.output).toContain("subagent limit reached (2 running)");
  });
});

describe("list-agents", () => {
  test("says so plainly when the session holds none", async () => {
    const result = await runTool(
      createListAgentsTool({ subagents: capability() }),
      {}
    );

    expect(result.output).toBe("No subagents.");
  });

  test("puts the name first and the age of a run beside it", async () => {
    const result = await runTool(
      createListAgentsTool({
        subagents: capability({
          list: () =>
            Promise.resolve({
              running: 1,
              limit: 8,
              subagents: [
                {
                  name: "AGENT-1",
                  sessionId: "child-1",
                  kind: "subagent",
                  subagentType: "explore",
                  status: "running",
                  runningMs: 12 * 60_000,
                },
                {
                  name: "AGENT-2",
                  sessionId: "child-2",
                  kind: "subagent",
                  subagentType: "general",
                  status: "idle",
                },
              ],
            }),
        }),
      }),
      {}
    );

    expect(result.output).toBe(
      [
        "1 of 8 running.",
        "",
        "- AGENT-1 (explore) running for 12m",
        "- AGENT-2 (general) idle",
      ].join("\n")
    );
  });

  test("names a Delegated Bot as one", async () => {
    const result = await runTool(
      createListAgentsTool({
        subagents: capability({
          list: () =>
            Promise.resolve({
              running: 1,
              limit: 8,
              subagents: [
                {
                  name: "AGENT-1",
                  sessionId: "child-1",
                  kind: "subagent",
                  subagentType: "bot",
                  delegateBot: {
                    id: "bot-reviewer",
                    name: "Reviewer",
                    avatarPath: null,
                  },
                  status: "running",
                  runningMs: 12 * 60_000,
                },
              ],
            }),
        }),
      }),
      {}
    );

    expect(result.output).toBe(
      [
        "1 of 8 running.",
        "",
        "- AGENT-1 (delegated Bot Reviewer) running for 12m",
      ].join("\n")
    );
  });
});

describe("send-message", () => {
  test("says it started a turn when the subagent was idle", async () => {
    const result = await runTool(
      createSendMessageTool({
        subagents: capability({ handoff: () => Promise.resolve("started") }),
      }),
      { name: "AGENT-1", text: "Look again." }
    );

    expect(result).toStrictEqual({
      output: "handed to AGENT-1; it started a turn",
      code: "ok",
      metadata: { name: "AGENT-1", handoff: "started" },
    });
  });

  test("says it queued when the subagent is still working", async () => {
    const result = await runTool(
      createSendMessageTool({
        subagents: capability({ handoff: () => Promise.resolve("queued") }),
      }),
      { name: "AGENT-1", text: "Also check the tests." }
    );

    expect(result.output).toBe(
      "queued for AGENT-1; it reads this at its next step boundary, or when it runs again"
    );
    expect(result.metadata).toStrictEqual({
      name: "AGENT-1",
      handoff: "queued",
    });
  });

  test("gives the message the call id, so a retried call writes one row", async () => {
    const seen: { name: string; text: string; dedupeKey: string }[] = [];
    await runTool(
      createSendMessageTool({
        subagents: capability({
          handoff: (request) => {
            seen.push(request);
            return Promise.resolve("queued");
          },
        }),
      }),
      { name: "AGENT-1", text: "Look again." }
    );

    expect(seen).toStrictEqual([
      { name: "AGENT-1", text: "Look again.", dedupeKey: "call-1" },
    ]);
  });

  test("refuses a name this session does not hold", async () => {
    const result = await runTool(
      createSendMessageTool({
        subagents: capability({
          handoff: () => Promise.reject(new SubagentNotFoundError("AGENT-9")),
        }),
      }),
      { name: "AGENT-9", text: "Hello." }
    );

    expect(result.code).toBe("error");
    expect(result.output).toBe('No subagent named "AGENT-9".');
  });

  test("says when the Bot that ran it is gone, instead of throwing", async () => {
    const unavailable = new SubagentUnavailableError("bot-reviewer");
    const result = await runTool(
      createSendMessageTool({
        subagents: capability({
          handoff: () => Promise.reject(unavailable),
        }),
      }),
      { name: "AGENT-1", text: "One more thing." }
    );

    expect(result.code).toBe("error");
    expect(result.output).toBe(unavailable.message);
  });
});

describe("stop-agent", () => {
  test("reports a run it stopped", async () => {
    const result = await runTool(
      createStopAgentTool({
        subagents: capability({
          stop: () => Promise.resolve({ stopped: true, dropped: 0 }),
        }),
      }),
      { name: "AGENT-1" }
    );

    expect(result.output).toBe("stopped AGENT-1");
    expect(result.metadata).toStrictEqual({
      name: "AGENT-1",
      stopped: true,
      dropped: 0,
    });
  });

  test("says how many waiting messages the stop threw away", async () => {
    const result = await runTool(
      createStopAgentTool({
        subagents: capability({
          stop: () => Promise.resolve({ stopped: true, dropped: 2 }),
        }),
      }),
      { name: "AGENT-1" }
    );

    expect(result.output).toBe("stopped AGENT-1 and dropped 2 waiting items");
  });

  test("still says how many it dropped when no run was live", async () => {
    const result = await runTool(
      createStopAgentTool({
        subagents: capability({
          stop: () => Promise.resolve({ stopped: false, dropped: 1 }),
        }),
      }),
      { name: "AGENT-1" }
    );

    expect(result.output).toBe(
      "AGENT-1 was not running and dropped 1 waiting item"
    );
  });

  test("does not claim to have stopped a subagent that already finished", async () => {
    const result = await runTool(
      createStopAgentTool({
        subagents: capability({
          stop: () => Promise.resolve({ stopped: false, dropped: 0 }),
        }),
      }),
      { name: "AGENT-1" }
    );

    expect(result.output).toBe("AGENT-1 was not running");
    expect(result.metadata).toStrictEqual({
      name: "AGENT-1",
      stopped: false,
      dropped: 0,
    });
  });
});
