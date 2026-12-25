import {
  AgentTurnAssembler,
  unrecordedRequestOf,
} from "@workspace/agent-client";
import type { AgentStreamEvent, ApprovalPolicy } from "@workspace/agent-client";
import { jsonSchema, tool } from "ai";
import type { ToolSet } from "ai";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";

import type { AgentContext } from "../../src/agent-context.js";
import type { ToolApprovalPattern } from "../../src/approval/index.js";
import type { ToolStartDecision } from "../../src/hooks-manager.js";
import { HooksManager, TOOL_DENIED_TEXT } from "../../src/hooks-manager.js";
import { resolveCatalogCall } from "../../src/tools/call-tool.js";
import type {
  AgentToolCall,
  CallTargetResolver,
} from "../../src/tools/execution.js";
import {
  declaredTools,
  executeToolCalls,
  stripToolExecution,
} from "../../src/tools/execution.js";
import type { AgentToolSet } from "../../src/types.js";
import { testSandbox } from "../helpers/sandbox.js";

const turnId = "turn-1";
const stepId = "step-1";
const sessionId = "session-1";

// The executor only reads `primaryProjectDir` off the context; the class it is
// cast from is built by the host, not by the loop under test.
const context = {
  primaryProjectDir: "/tmp",
  sandbox: testSandbox("/tmp"),
} as unknown as AgentContext;

const sleep = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

type EchoOutput = { output: string; code: "ok" };

/** A tool that echoes its input back, so a rewrite is visible in the output. */
const echoTool = (
  execute: (input: { value: string }) => EchoOutput | Promise<EchoOutput>
) =>
  tool({
    description: "Echoes a value.",
    inputSchema: z.object({ value: z.string() }),
    execute,
    toModelOutput: ({ output }) => ({ type: "text", value: output.output }),
  });

/** A tool that takes `ms` to finish and returns its name. */
const slowTool = (name: string, ms: number) =>
  tool({
    description: `Waits ${ms}ms.`,
    inputSchema: z.object({}),
    execute: async () => {
      await sleep(ms);
      return { output: name, code: "ok" as const };
    },
    toModelOutput: ({ output }) => ({ type: "text", value: output.output }),
  });

/** 一个只回一句 ok 的工具，用来验声明集里有没有它。 */
const quietEcho = () => ({ output: "ok", code: "ok" as const });

/** 把 `call-tool({name, input})` 摊成一次真实调用。 */
const routeTo = (toolCall: AgentToolCall) => {
  if (toolCall.toolName !== "call-tool") {
    return;
  }

  const input = toolCall.input as { name: string; input: unknown };

  return { toolName: input.name, input: input.input };
};

/** A tool that reports twice before it is done, as `task` does. */
const streamingTool = () =>
  tool({
    description: "Reports twice.",
    inputSchema: z.object({}),
    async *execute(): AsyncGenerator<EchoOutput> {
      yield { output: "half", code: "ok" };
      yield { output: "done", code: "ok" };
    },
    toModelOutput: ({ output }) => ({ type: "text", value: output.output }),
  });

function run(
  tools: ToolSet,
  toolCalls: AgentToolCall[],
  hooks = new HooksManager(),
  decideToolApproval?: ToolApprovalPattern,
  resolveCallTarget?: CallTargetResolver,
  approvalPolicy?: ApprovalPolicy
) {
  const events: AgentStreamEvent<AgentToolSet>[] = [];

  return executeToolCalls({
    tools,
    toolCalls,
    sessionId,
    turnId,
    stepId,
    messages: [],
    context,
    hooks,
    extensionApi: {},
    decideToolApproval,
    resolveCallTarget,
    ...(approvalPolicy === undefined ? {} : { approvalPolicy }),
    write: (event) => {
      events.push(event);
      return Promise.resolve();
    },
  }).then((result) => ({ result, events }));
}

/** An echo tool that records every input it is actually run with. */
const recordingTool = (ran: string[]) =>
  echoTool(({ value }) => {
    ran.push(value);
    return { output: value, code: "ok" as const };
  });

/** Asks only for the value "secret", so the call's input decides the answer. */
const decideByValue: ToolApprovalPattern = (request) => {
  if (request.toolName !== "write-file") {
    return;
  }

  return (request.input as { value: string }).value === "secret"
    ? { decision: "ask" }
    : { decision: "allow" };
};

describe(declaredTools, () => {
  test("leaves out a deferred tool and declares the rest", () => {
    const tools = {
      echo: echoTool(quietEcho),
      linear__list_issues: echoTool(quietEcho),
    };
    const declared = declaredTools(
      tools,
      new Map([["linear__list_issues", "deferred" as const]])
    );

    expect(Object.keys(declared)).toStrictEqual(["echo"]);
    // The real set is untouched: a deferred tool is still runnable by name.
    expect(tools).toHaveProperty("linear__list_issues.execute");
  });

  test("treats a tool with no record as declared", () => {
    const declared = declaredTools({ echo: echoTool(quietEcho) }, new Map());

    expect(Object.keys(declared)).toStrictEqual(["echo"]);
  });
});

describe(stripToolExecution, () => {
  test("drops execute and leaves everything else, original included", () => {
    const original = {
      echo: echoTool(({ value }) => ({
        output: value,
        code: "ok" as const,
      })),
    };
    const stripped = stripToolExecution(original);

    expect(stripped.echo).not.toHaveProperty("execute");
    expect(stripped.echo).toHaveProperty("description", "Echoes a value.");
    expect(stripped.echo).toHaveProperty("inputSchema");
    expect(stripped.echo).toHaveProperty("toModelOutput");

    // The agent keeps the real set: stripping is what makes the SDK hand the
    // calls back to us, so the tool that runs must still be executable.
    expect(original.echo.execute).toBeTypeOf("function");
  });
});

describe(executeToolCalls, () => {
  test("asks about the routed tool while recording the route", async () => {
    const asked: string[] = [];
    const hooks = new HooksManager();
    hooks.on("pre_tool_call", (event) => {
      asked.push(event.toolName);
    });

    const { result, events } = await run(
      {
        linear__list_issues: echoTool(({ value }) => ({
          output: value,
          code: "ok" as const,
        })),
      },
      [
        {
          toolCallId: "call-1",
          toolName: "call-tool",
          input: { name: "linear__list_issues", input: { value: "x" } },
        },
      ],
      hooks,
      (request) => {
        asked.push(`approval:${request.toolName}`);
        return { decision: "allow" };
      },
      (toolCall) => {
        if (toolCall.toolName !== "call-tool") {
          return;
        }

        const input = toolCall.input as { name: string; input: unknown };

        return { toolName: input.name, input: input.input };
      }
    );

    // 钩子与审批看到的是带注解的真实工具名。
    expect(asked).toStrictEqual([
      "linear__list_issues",
      "approval:linear__list_issues",
    ]);
    expect(result.outcomes[0]?.type).toBe("result");

    // 事件与写回模型的 tool-result 仍然是模型发出那个名字，
    // 否则助手消息里的调用和它的结果对不上。
    expect(events[0]).toMatchObject({
      type: "tool.result",
      toolName: "call-tool",
    });
    expect(result.toolMessages[0]?.content[0]).toMatchObject({
      type: "tool-result",
      toolName: "call-tool",
      toolCallId: "call-1",
    });
  });

  test("routes a real catalogue call through approval under the real name", async () => {
    // 用真正的解析函数，而不是测试里的桩：审批拿到的必须是真实工具名和真实入参，
    // MCP 的注解就挂在那上面。
    const asked: { input: unknown; toolName: string }[] = [];
    const { result } = await run(
      {
        linear__list_issues: echoTool(({ value }) => ({
          output: value,
          code: "ok" as const,
        })),
      },
      [
        {
          toolCallId: "call-1",
          toolName: "call-tool",
          input: { name: "linear__list_issues", input: { value: "x" } },
        },
      ],
      new HooksManager(),
      (request) => {
        asked.push({ toolName: request.toolName, input: request.input });
        return { decision: "allow" };
      },
      resolveCatalogCall
    );

    expect(asked).toStrictEqual([
      { toolName: "linear__list_issues", input: { value: "x" } },
    ]);
    expect(result.outcomes[0]?.type).toBe("result");
  });

  test("refuses a routed input that breaks the real tool's schema", async () => {
    const ran: string[] = [];
    const { result } = await run(
      {
        linear__create_issue: echoTool(({ value }) => {
          ran.push(value);
          return { output: value, code: "ok" as const };
        }),
      },
      [
        {
          toolCallId: "call-1",
          toolName: "call-tool",
          input: { name: "linear__create_issue", input: { value: 42 } },
        },
      ],
      new HooksManager(),
      () => ({ decision: "allow" }),
      routeTo
    );

    // 校验发生在执行之前，所以真实工具一次都没跑。
    expect(ran).toStrictEqual([]);
    expect(result.outcomes[0]?.type).toBe("error");
    // 错误要说清是哪个工具、哪个参数，否则模型只能靠猜。
    expect(result.outcomes[0]?.errorText).toContain("linear__create_issue");
    expect(result.outcomes[0]?.errorText).toContain("value");
  });

  test("passes a routed MCP input through to the server unchecked", async () => {
    // MCP 工具带的是服务器给的 JSON Schema，本地没有校验器。这条测试把边界
    // 钉住：入参原样送到服务器，由它拒绝，而不是在这里假装校验过。
    const ran: unknown[] = [];
    const mcp = tool({
      description: "An MCP-shaped tool.",
      inputSchema: jsonSchema({
        type: "object",
        properties: { value: { type: "string" } },
        required: ["value"],
      }),
      execute: (input) => {
        ran.push(input);
        return { output: "ok", code: "ok" as const };
      },
      toModelOutput: ({ output }) => ({ type: "text", value: output.output }),
    });

    await run(
      { linear__create_issue: mcp },
      [
        {
          toolCallId: "call-1",
          toolName: "call-tool",
          input: { name: "linear__create_issue", input: { value: 42 } },
        },
      ],
      new HooksManager(),
      () => ({ decision: "allow" }),
      routeTo
    );

    expect(ran).toStrictEqual([{ value: 42 }]);
  });

  test("runs a routed call with the schema's defaults applied", async () => {
    const defaulted = tool({
      description: "Takes an optional limit.",
      inputSchema: z.object({
        value: z.string(),
        limit: z.number().default(5),
      }),
      execute: ({ value, limit }) => ({
        output: `${value}:${limit}`,
        code: "ok" as const,
      }),
      toModelOutput: ({ output }) => ({ type: "text", value: output.output }),
    });

    const { result } = await run(
      { linear__create_issue: defaulted },
      [
        {
          toolCallId: "call-1",
          toolName: "call-tool",
          input: { name: "linear__create_issue", input: { value: "x" } },
        },
      ],
      new HooksManager(),
      () => ({ decision: "allow" }),
      routeTo
    );

    expect(result.outcomes[0]).toMatchObject({
      type: "result",
      output: { output: "x:5", code: "ok" },
    });
  });

  test("runs a step's calls concurrently", async () => {
    const startedAt = performance.now();
    const { result } = await run(
      { a: slowTool("a", 100), b: slowTool("b", 100) },
      [
        { toolCallId: "call-a", toolName: "a", input: {} },
        { toolCallId: "call-b", toolName: "b", input: {} },
      ]
    );
    const total = performance.now() - startedAt;

    expect(result.outcomes.map((outcome) => outcome.type)).toStrictEqual([
      "result",
      "result",
    ]);
    // Serially this would take two waits; concurrently it pays for one.
    expect(total).toBeLessThan(180);
  });

  test("reports a result as a protocol event and a tool message", async () => {
    const { result, events } = await run(
      {
        echo: echoTool(({ value }) => ({
          output: `echo:${value}`,
          code: "ok" as const,
        })),
      },
      [{ toolCallId: "call-1", toolName: "echo", input: { value: "hi" } }]
    );

    expect(events).toStrictEqual([
      {
        type: "tool.result",
        turnId,
        stepId,
        createdAt: expect.any(Number),
        toolCallId: "call-1",
        toolName: "echo",
        input: { value: "hi" },
        output: { output: "echo:hi", code: "ok" },
        providerExecuted: false,
      },
    ]);

    // The model-facing output goes through the tool's own `toModelOutput`.
    expect(result.toolMessages).toStrictEqual([
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "echo",
            output: { type: "text", value: "echo:hi" },
          },
        ],
      },
    ]);
    expect(result.toolExecutionMs["call-1"]).toBeGreaterThanOrEqual(0);
  });

  test("publishes what a streaming tool reports before its result", async () => {
    const { result, events } = await run({ stream: streamingTool() }, [
      { toolCallId: "call-1", toolName: "stream", input: {} },
    ]);

    // Every value a stream yields is a report, the last one included: the SDK
    // reads a stream that way, so the value that turns out to be the result is
    // announced as a report before it is announced as the result. Only the
    // events carry the reports — the model and the step are given the result
    // alone.
    expect(events).toStrictEqual([
      {
        type: "tool.result",
        turnId,
        stepId,
        createdAt: expect.any(Number),
        toolCallId: "call-1",
        toolName: "stream",
        input: {},
        output: { output: "half", code: "ok" },
        preliminary: true,
        providerExecuted: false,
      },
      {
        type: "tool.result",
        turnId,
        stepId,
        createdAt: expect.any(Number),
        toolCallId: "call-1",
        toolName: "stream",
        input: {},
        output: { output: "done", code: "ok" },
        preliminary: true,
        providerExecuted: false,
      },
      {
        type: "tool.result",
        turnId,
        stepId,
        createdAt: expect.any(Number),
        toolCallId: "call-1",
        toolName: "stream",
        input: {},
        output: { output: "done", code: "ok" },
        providerExecuted: false,
      },
    ]);

    expect(result.outcomes).toStrictEqual([
      {
        toolCallId: "call-1",
        type: "result",
        output: { output: "done", code: "ok" },
        durationMs: expect.any(Number),
      },
    ]);
    expect(result.toolMessages).toStrictEqual([
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "stream",
            output: { type: "text", value: "done" },
          },
        ],
      },
    ]);
  });

  test("keeps the results in tool-call order however they finish", async () => {
    const { result } = await run(
      { slow: slowTool("slow", 80), fast: slowTool("fast", 0) },
      [
        { toolCallId: "call-slow", toolName: "slow", input: {} },
        { toolCallId: "call-fast", toolName: "fast", input: {} },
      ]
    );

    expect(result.outcomes.map((outcome) => outcome.toolCallId)).toStrictEqual([
      "call-slow",
      "call-fast",
    ]);
  });

  describe("pre_tool_call", () => {
    test("a denial stops the call and answers the model with one", async () => {
      const hooks = new HooksManager();
      hooks.on("pre_tool_call", () => ({
        decision: "deny",
        reason: "not now",
      }));

      // Never expected to run: the denial is what this test is about.
      const execute = vi.fn<(input: { value: string }) => EchoOutput>();
      const { result, events } = await run(
        { echo: echoTool(execute) },
        [{ toolCallId: "call-1", toolName: "echo", input: { value: "hi" } }],
        hooks
      );

      expect(execute).not.toHaveBeenCalled();
      expect(events).toStrictEqual([
        {
          type: "tool.output-denied",
          turnId,
          stepId,
          createdAt: expect.any(Number),
          toolCallId: "call-1",
          toolName: "echo",
          providerExecuted: false,
          errorText: "not now",
        },
      ]);
      expect(result.outcomes).toStrictEqual([
        {
          toolCallId: "call-1",
          type: "denied",
          durationMs: expect.any(Number),
        },
      ]);
      expect(result.toolMessages).toStrictEqual([
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "call-1",
              toolName: "echo",
              output: { type: "error-text", value: "not now" },
            },
          ],
        },
      ]);
    });

    test("a denial with no reason answers the model with the generic text", async () => {
      const hooks = new HooksManager();
      hooks.on("pre_tool_call", () => ({ decision: "deny" }));

      const execute = vi.fn<(input: { value: string }) => EchoOutput>();
      const { result } = await run(
        { echo: echoTool(execute) },
        [{ toolCallId: "call-1", toolName: "echo", input: { value: "hi" } }],
        hooks
      );

      expect(result.toolMessages).toStrictEqual([
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "call-1",
              toolName: "echo",
              output: { type: "error-text", value: TOOL_DENIED_TEXT },
            },
          ],
        },
      ]);
    });

    test("a refusal wins however the handlers are ranked", async () => {
      const hooks = new HooksManager();
      const lowPriority = vi.fn<() => ToolStartDecision>(() => ({
        decision: "allow",
      }));
      const highPriority = vi.fn<() => ToolStartDecision>(() => ({
        decision: "deny",
      }));

      hooks.on("pre_tool_call", lowPriority, { priority: 0 });
      hooks.on("pre_tool_call", highPriority, { priority: 10 });

      // Never expected to run: the denial is the answer, whatever the ranking.
      const execute = vi.fn<() => EchoOutput>();
      const { events } = await run(
        { echo: echoTool(execute) },
        [{ toolCallId: "call-1", toolName: "echo", input: { value: "hi" } }],
        hooks
      );

      // Both ran — the lower one may be listening for its side effect — and the
      // refusal stands: no handler talks another out of one.
      expect(highPriority).toHaveBeenCalledOnce();
      expect(lowPriority).toHaveBeenCalledOnce();
      expect(execute).not.toHaveBeenCalled();
      expect(events[0]).toMatchObject({ type: "tool.output-denied" });
    });

    test("a refusal outranks a handler that would have asked", async () => {
      const hooks = new HooksManager();
      hooks.on("pre_tool_call", () => ({ decision: "ask" }));
      hooks.on("pre_tool_call", () => ({ decision: "deny" }));

      const ran: string[] = [];
      const { result, events } = await run(
        { echo: recordingTool(ran) },
        [{ toolCallId: "call-1", toolName: "echo", input: { value: "hi" } }],
        hooks
      );

      // The user is not put the question: a hook refused the call, and that is
      // not the user's to answer over.
      expect(ran).toStrictEqual([]);
      expect(result.awaitingApproval).toBeFalsy();
      expect(result.outcomes).toStrictEqual([
        {
          toolCallId: "call-1",
          type: "denied",
          durationMs: expect.any(Number),
        },
      ]);
      expect(events.map((event) => event.type)).toStrictEqual([
        "tool.output-denied",
      ]);
    });

    test("a handler that abstains leaves the call alone", async () => {
      const hooks = new HooksManager();
      hooks.on("pre_tool_call", () => {});

      const { events } = await run(
        {
          echo: echoTool(({ value }) => ({
            output: value,
            code: "ok" as const,
          })),
        },
        [{ toolCallId: "call-1", toolName: "echo", input: { value: "hi" } }],
        hooks
      );

      expect(events[0]).toMatchObject({ type: "tool.result" });
    });
  });

  test("a tool that throws becomes a tool error, not a failed step", async () => {
    const { result, events } = await run(
      {
        echo: echoTool(() => {
          throw new Error("boom");
        }),
      },
      [{ toolCallId: "call-1", toolName: "echo", input: { value: "hi" } }]
    );

    expect(events).toStrictEqual([
      {
        type: "tool.error",
        turnId,
        stepId,
        createdAt: expect.any(Number),
        toolCallId: "call-1",
        toolName: "echo",
        input: { value: "hi" },
        error: "boom",
      },
    ]);
    expect(result.outcomes).toStrictEqual([
      {
        toolCallId: "call-1",
        type: "error",
        errorText: "boom",
        durationMs: expect.any(Number),
      },
    ]);
    expect(result.toolMessages).toStrictEqual([
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "echo",
            output: { type: "error-text", value: "boom" },
          },
        ],
      },
    ]);
  });

  describe("a call the user has to approve", () => {
    test("answers a refused call without waiting for the user", async () => {
      const hooks = new HooksManager();
      hooks.on("pre_tool_call", (event) => {
        if (event.toolName === "refused") {
          return { decision: "deny" };
        }
        return event.toolName === "risky" ? { decision: "ask" } : undefined;
      });

      const ran: string[] = [];
      const { result, events } = await run(
        { refused: recordingTool(ran), risky: recordingTool(ran) },
        [
          { toolCallId: "call-1", toolName: "refused", input: { value: "a" } },
          { toolCallId: "call-2", toolName: "risky", input: { value: "b" } },
        ],
        hooks
      );

      // A hook's refusal is already an answer, and the user cannot take it
      // back: it is reported now, while the asking call is left open.
      expect(ran).toStrictEqual([]);
      expect(result.awaitingApproval).toBeTruthy();
      expect(result.outcomes).toStrictEqual([
        {
          toolCallId: "call-1",
          type: "denied",
          durationMs: expect.any(Number),
        },
      ]);
      expect(events.map((event) => event.type)).toStrictEqual([
        "tool.output-denied",
        "tool.approval-request",
      ]);
    });

    test("still refuses a call a hook turns down, approval or not", async () => {
      const hooks = new HooksManager();
      hooks.on("pre_tool_call", () => ({ decision: "deny" }));

      const ran: string[] = [];
      const { result } = await run(
        { echo: recordingTool(ran) },
        [{ toolCallId: "call-1", toolName: "echo", input: { value: "hi" } }],
        hooks
      );

      expect(ran).toStrictEqual([]);
      expect(result.outcomes).toStrictEqual([
        {
          toolCallId: "call-1",
          type: "denied",
          durationMs: expect.any(Number),
        },
      ]);
    });

    test("leaves a batch nothing asked about alone", async () => {
      const ran: string[] = [];
      const { result } = await run({ echo: recordingTool(ran) }, [
        { toolCallId: "call-1", toolName: "echo", input: { value: "hi" } },
      ]);

      expect(ran).toStrictEqual(["hi"]);
      expect(result.awaitingApproval).toBeFalsy();
    });

    test("leaves the rest of the batch for after the answer", async () => {
      const ran: string[] = [];
      const { result } = await run(
        { echo: recordingTool(ran), risky: recordingTool(ran) },
        [
          { toolCallId: "call-1", toolName: "echo", input: { value: "run" } },
          { toolCallId: "call-2", toolName: "risky", input: { value: "ask" } },
        ],
        new HooksManager(),
        ({ toolName }) =>
          toolName === "risky" ? { decision: "ask" } : undefined
      );

      // The user answers about the step's calls as a whole: the allowed call
      // waits for that answer rather than running first.
      expect(ran).toStrictEqual([]);
      expect(result.awaitingApproval).toBeTruthy();
    });

    test("does not know tool names on its own", async () => {
      const ran: string[] = [];
      const { result } = await run({ "write-file": recordingTool(ran) }, [
        {
          toolCallId: "call-1",
          toolName: "write-file",
          input: { value: "hi" },
        },
      ]);

      // 审批是策略，由扩展声明；内核不应把 `write-file` 当成特例。
      expect(ran).toStrictEqual(["hi"]);
      expect(result.awaitingApproval).toBeFalsy();
    });

    test("asks when the policy says so", async () => {
      const ran: string[] = [];
      const { result } = await run(
        { "write-file": recordingTool(ran) },
        [
          {
            toolCallId: "call-1",
            toolName: "write-file",
            input: { value: "hi" },
          },
        ],
        new HooksManager(),
        ({ toolName }) =>
          toolName === "write-file" ? { decision: "ask" } : undefined
      );

      expect(ran).toStrictEqual([]);
      expect(result.awaitingApproval).toBeTruthy();
    });

    test("decides by the call's input", async () => {
      const ran: string[] = [];
      const allowed = await run(
        { "write-file": recordingTool(ran) },
        [
          {
            toolCallId: "call-1",
            toolName: "write-file",
            input: { value: "notes" },
          },
        ],
        new HooksManager(),
        decideByValue
      );

      expect(ran).toStrictEqual(["notes"]);
      expect(allowed.result.awaitingApproval).toBeFalsy();

      const asked = await run(
        { "write-file": recordingTool(ran) },
        [
          {
            toolCallId: "call-2",
            toolName: "write-file",
            input: { value: "secret" },
          },
        ],
        new HooksManager(),
        decideByValue
      );

      expect(ran).toStrictEqual(["notes"]);
      expect(asked.result.awaitingApproval).toBeTruthy();
    });

    test("a non-unrestricted policy allow does not close a hook ask", async () => {
      const hooks = new HooksManager();
      hooks.on("pre_tool_call", () => ({ decision: "ask" }));

      const ran: string[] = [];
      const { result } = await run(
        { "write-file": recordingTool(ran) },
        [
          {
            toolCallId: "call-1",
            toolName: "write-file",
            input: { value: "hi" },
          },
        ],
        hooks,
        () => ({ decision: "allow" }),
        undefined,
        "edit"
      );

      expect(ran).toStrictEqual([]);
      expect(result.awaitingApproval).toBeTruthy();
    });

    test("unrestricted policy closes a hook ask", async () => {
      const hooks = new HooksManager();
      hooks.on("pre_tool_call", () => ({ decision: "ask" }));

      const ran: string[] = [];
      const { result } = await run(
        { "write-file": recordingTool(ran) },
        [
          {
            toolCallId: "call-1",
            toolName: "write-file",
            input: { value: "hi" },
          },
        ],
        hooks,
        () => ({ decision: "allow" }),
        undefined,
        "unrestricted"
      );

      expect(ran).toStrictEqual(["hi"]);
      expect(result.awaitingApproval).toBeFalsy();
    });

    test("the policy's deny outranks a hook's allow", async () => {
      const hooks = new HooksManager();
      hooks.on("pre_tool_call", () => ({ decision: "allow" }));

      const ran: string[] = [];
      const { result } = await run(
        { "write-file": recordingTool(ran) },
        [
          {
            toolCallId: "call-1",
            toolName: "write-file",
            input: { value: "hi" },
          },
        ],
        hooks,
        () => ({ decision: "deny" })
      );

      expect(ran).toStrictEqual([]);
      expect(result.outcomes.map((outcome) => outcome.type)).toStrictEqual([
        "denied",
      ]);
    });

    test("a hook's refusal outranks the policy's ask", async () => {
      const hooks = new HooksManager();
      hooks.on("pre_tool_call", () => ({ decision: "deny" }));

      const ran: string[] = [];
      const { result } = await run(
        { "write-file": recordingTool(ran) },
        [
          {
            toolCallId: "call-1",
            toolName: "write-file",
            input: { value: "hi" },
          },
        ],
        hooks,
        () => ({ decision: "ask" })
      );

      expect(ran).toStrictEqual([]);
      expect(result.outcomes).toStrictEqual([
        {
          toolCallId: "call-1",
          type: "denied",
          durationMs: expect.any(Number),
        },
      ]);
      expect(result.awaitingApproval).toBeFalsy();
    });
  });

  test("a tool the set does not have is an error, not a pass", async () => {
    const { result, events } = await run({}, [
      { toolCallId: "call-1", toolName: "invented", input: {} },
    ]);

    expect(events[0]).toMatchObject({
      type: "tool.error",
      toolName: "invented",
      error: 'No executable tool named "invented".',
    });
    expect(result.outcomes[0]).toMatchObject({ type: "error" });
  });

  test("reports nothing for a step with no calls", async () => {
    const { result, events } = await run({}, []);

    expect(events).toStrictEqual([]);
    expect(result.outcomes).toStrictEqual([]);
    expect(result.toolMessages).toStrictEqual([]);
    expect(result.toolExecutionMs).toStrictEqual({});
  });

  test("every call is answered, whatever its outcome", async () => {
    const hooks = new HooksManager();
    hooks.on("pre_tool_call", (event) =>
      event.toolName === "denied" ? { decision: "deny" } : undefined
    );

    const { result } = await run(
      {
        echo: echoTool(({ value }) => ({
          output: value,
          code: "ok" as const,
        })),
        denied: echoTool(({ value }) => ({
          output: value,
          code: "ok" as const,
        })),
      },
      [
        { toolCallId: "call-1", toolName: "echo", input: { value: "a" } },
        { toolCallId: "call-2", toolName: "denied", input: { value: "b" } },
      ],
      hooks
    );

    // A denial is an answer: the model is told the call was refused, so the
    // loop can carry on rather than stopping on an unanswered call.
    expect(result.outcomes.map((outcome) => outcome.type)).toStrictEqual([
      "result",
      "denied",
    ]);
  });
});

describe("the synthesized events", () => {
  /** Builds the part the way the SDK's own chunks would, then feeds ours in. */
  async function buildPart(
    events: AgentStreamEvent<AgentToolSet>[]
  ): Promise<string> {
    const assembler = new AgentTurnAssembler<AgentToolSet>({ turns: [] });

    await assembler.push({
      type: "turn.start",
      turnId,
      turnType: "assistant",
      createdAt: 0,
    });
    await assembler.push({
      type: "step.start",
      stepId,
      stepType: "assistant",
      request: unrecordedRequestOf("test-model"),
      turnId,
      createdAt: 0,
    });
    await assembler.push({
      type: "tool.input-start",
      id: "call-1",
      toolName: "echo",
      turnId,
      stepId,
      createdAt: 0,
    });
    await assembler.push({
      type: "tool.call",
      toolCallId: "call-1",
      toolName: "echo",
      input: { value: "hi" },
      turnId,
      stepId,
      createdAt: 0,
    } as AgentStreamEvent<AgentToolSet>);

    for (const event of events) {
      await assembler.push(event);
    }

    const step = assembler.turns[0]?.content[0];
    const part =
      step && "content" in step
        ? step.content.find((candidate) => candidate.type.startsWith("tool-"))
        : undefined;

    return (part && "state" in part ? part.state : undefined) ?? "missing";
  }

  test("land a successful call in output-available", async () => {
    const { events } = await run(
      {
        echo: echoTool(({ value }) => ({
          output: value,
          code: "ok" as const,
        })),
      },
      [{ toolCallId: "call-1", toolName: "echo", input: { value: "hi" } }]
    );

    await expect(buildPart(events)).resolves.toBe("output-available");
  });

  test("land a failed call in output-error", async () => {
    const { events } = await run(
      {
        echo: echoTool(() => {
          throw new Error("boom");
        }),
      },
      [{ toolCallId: "call-1", toolName: "echo", input: { value: "hi" } }]
    );

    await expect(buildPart(events)).resolves.toBe("output-error");
  });

  test("land a held call in approval-requested", async () => {
    const hooks = new HooksManager();
    hooks.on("pre_tool_call", () => ({ decision: "ask" }));

    const { events } = await run(
      { echo: echoTool(() => ({ output: "x", code: "ok" as const })) },
      [{ toolCallId: "call-1", toolName: "echo", input: { value: "hi" } }],
      hooks
    );

    await expect(buildPart(events)).resolves.toBe("approval-requested");
  });

  test("land a denied call in output-denied", async () => {
    const hooks = new HooksManager();
    hooks.on("pre_tool_call", () => ({ decision: "deny" }));

    const { events } = await run(
      { echo: echoTool(() => ({ output: "x", code: "ok" as const })) },
      [{ toolCallId: "call-1", toolName: "echo", input: { value: "hi" } }],
      hooks
    );

    await expect(buildPart(events)).resolves.toBe("output-denied");
  });
});

describe("the timing on text and reasoning parts", () => {
  /** An assembler holding one assistant turn with one empty assistant step. */
  async function buildEmptyStep(): Promise<AgentTurnAssembler<AgentToolSet>> {
    const assembler = new AgentTurnAssembler<AgentToolSet>({ turns: [] });

    await assembler.push({
      type: "turn.start",
      turnId,
      turnType: "assistant",
      createdAt: 0,
    });
    await assembler.push({
      type: "step.start",
      stepId,
      stepType: "assistant",
      request: unrecordedRequestOf("test-model"),
      turnId,
      createdAt: 0,
    });

    return assembler;
  }

  /** The step's parts, which are what the events above landed on. */
  // oxlint-disable-next-line unicorn/consistent-function-scoping
  const stepContent = (assembler: AgentTurnAssembler<AgentToolSet>) => {
    const step = assembler.turns[0]?.content[0];
    return step && "content" in step ? step.content : [];
  };

  test("stamp a text part with the times it started and ended", async () => {
    const assembler = await buildEmptyStep();

    await assembler.push({
      type: "text.start",
      id: "text-1",
      turnId,
      stepId,
      createdAt: 100,
    });
    await assembler.push({
      type: "text.delta",
      id: "text-1",
      turnId,
      stepId,
      createdAt: 150,
      text: "hi",
    });
    await assembler.push({
      type: "text.end",
      id: "text-1",
      turnId,
      stepId,
      createdAt: 200,
    });

    expect(stepContent(assembler)).toStrictEqual([
      {
        type: "text",
        text: "hi",
        state: "done",
        createdAt: 100,
        completedAt: 200,
        // No event carried any, and the part holds the key either way.
        providerMetadata: undefined,
      },
    ]);
  });

  test("stamp a reasoning part the same way", async () => {
    const assembler = await buildEmptyStep();

    await assembler.push({
      type: "reasoning.start",
      id: "reasoning-1",
      turnId,
      stepId,
      createdAt: 100,
    });
    await assembler.push({
      type: "reasoning.delta",
      id: "reasoning-1",
      turnId,
      stepId,
      createdAt: 150,
      text: "hmm",
    });
    await assembler.push({
      type: "reasoning.end",
      id: "reasoning-1",
      turnId,
      stepId,
      createdAt: 200,
    });

    expect(stepContent(assembler)).toStrictEqual([
      {
        type: "reasoning",
        text: "hmm",
        state: "done",
        createdAt: 100,
        completedAt: 200,
        providerMetadata: undefined,
      },
    ]);
  });

  test("leave a part still streaming without a completion time", async () => {
    const assembler = await buildEmptyStep();

    await assembler.push({
      type: "text.start",
      id: "text-1",
      turnId,
      stepId,
      createdAt: 100,
    });

    const [part] = stepContent(assembler);
    expect(part).toMatchObject({ state: "streaming", createdAt: 100 });
    expect(part).not.toHaveProperty("completedAt");
  });

  test("time a part the stream never ended, so a settled one is not read as streaming", async () => {
    const assembler = await buildEmptyStep();

    await assembler.push({
      type: "text.start",
      id: "text-1",
      turnId,
      stepId,
      createdAt: 100,
    });

    const before = Date.now();
    assembler.settle("aborted");
    const after = Date.now();

    const [part] = stepContent(assembler);
    expect(part).toMatchObject({ state: "done", createdAt: 100 });

    const completedAt =
      part && "completedAt" in part ? part.completedAt : undefined;
    expect(completedAt).toBeGreaterThanOrEqual(before);
    expect(completedAt).toBeLessThanOrEqual(after);
  });
});
