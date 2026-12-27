import { tool } from "ai";
import type { ModelMessage, TextStreamPart, ToolSet } from "ai";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";

import type {
  ModelGateway,
  StreamStepRequest,
  StreamStepResult,
} from "../../src/kernel/model-gateway.js";
import { createModelGateway } from "../../src/model/gateway.js";
import { testModel } from "../helpers/model-target.js";
import { startProvider, useStartedProviders } from "../testing/helpers.js";

const gatewayFor = (baseURL: string): ModelGateway =>
  createModelGateway({
    resolve: (ref) => ({
      ref,
      name: "Fake",
      protocol: "chat-completions",
      baseURL,
      apiKey: "sk-test",
    }),
    sessionId: "session-1",
  });

const baseRequest = (): StreamStepRequest => ({
  instructions: "",
  tools: {},
  messages: [{ role: "user", content: "Hi." }],
});

/** Settle both promises at once and drain the stream, so none rejects alone. */
const consume = async (result: StreamStepResult) => {
  const finalStep = result.finalStep.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error })
  );
  const responseMessages = result.responseMessages.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error })
  );

  const chunks: TextStreamPart<ToolSet>[] = [];
  let streamError: unknown;
  try {
    const reader = result.stream.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      chunks.push(value);
    }
  } catch (error) {
    streamError = error;
  }

  return {
    chunks,
    finalStep: await finalStep,
    responseMessages: await responseMessages,
    streamError,
  };
};

const textOf = (chunks: readonly TextStreamPart<ToolSet>[]): string =>
  chunks
    .flatMap((chunk) => (chunk.type === "text-delta" ? [chunk.text] : []))
    .join("");

describe("the model gateway over HTTP", () => {
  useStartedProviders();

  test("streams a text step and returns its messages", async () => {
    const provider = await startProvider({
      scenario: {
        name: "gateway-text",
        models: ["test-model"],
        rules: [{ when: { stream: true }, answer: "Hello." }],
      },
    });

    const outcome = await consume(
      gatewayFor(provider.baseURL).streamStep(testModel(), {
        instructions: "Be brief.",
        tools: {},
        messages: [{ role: "user", content: "Hi." }],
      })
    );

    if (!outcome.finalStep.ok) {
      throw outcome.finalStep.error;
    }
    expect({
      streamError: outcome.streamError,
      finishReason: outcome.finalStep.value.finishReason,
      text: textOf(outcome.chunks),
      responseMessages: JSON.stringify(outcome.responseMessages),
      requestCount: provider.requests.length,
    }).toStrictEqual({
      streamError: undefined,
      finishReason: "stop",
      text: "Hello.",
      responseMessages: expect.stringContaining("Hello."),
      requestCount: 1,
    });
  });

  test("streams a tool call, then accepts the tool result in the next request", async () => {
    const provider = await startProvider({
      scenario: {
        name: "gateway-tool",
        models: ["test-model"],
        rules: [
          {
            when: { stream: true },
            toolCall: { id: "call-1", name: "echo", args: { value: "hi" } },
          },
          { when: { stream: true }, answer: "Done." },
        ],
      },
    });
    const gateway = gatewayFor(provider.baseURL);
    const execute = vi.fn<(input: { value: string }) => string>(
      ({ value }) => value
    );
    const echo = tool({
      description: "Echo a value.",
      inputSchema: z.object({ value: z.string() }),
      execute,
    });

    const first = await consume(
      gateway.streamStep(testModel(), {
        instructions: "",
        tools: { echo },
        messages: [{ role: "user", content: "Go." }],
      })
    );

    if (!first.finalStep.ok) {
      throw first.finalStep.error;
    }
    if (!first.responseMessages.ok) {
      throw first.responseMessages.error;
    }

    const messages: ModelMessage[] = [
      { role: "user", content: "Go." },
      ...first.responseMessages.value,
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "echo",
            output: { type: "text", value: "hi" },
          },
        ],
      },
    ];
    const second = await consume(
      gateway.streamStep(testModel(), {
        instructions: "",
        tools: { echo },
        messages,
      })
    );

    if (!second.finalStep.ok) {
      throw second.finalStep.error;
    }

    const body = provider.requests[1]?.body as
      | { messages?: { role?: string; tool_call_id?: string }[] }
      | undefined;
    expect({
      first: {
        finishReason: first.finalStep.value.finishReason,
        toolCalls: first.finalStep.value.toolCalls,
        executeCalls: execute.mock.calls.length,
      },
      second: {
        finishReason: second.finalStep.value.finishReason,
        text: textOf(second.chunks),
      },
      requestCount: provider.requests.length,
      hasToolResult: body?.messages?.some(
        (message) =>
          message.role === "tool" && message.tool_call_id === "call-1"
      ),
    }).toMatchObject({
      first: {
        finishReason: "tool-calls",
        toolCalls: [
          {
            toolCallId: "call-1",
            toolName: "echo",
            input: { value: "hi" },
          },
        ],
        executeCalls: 0,
      },
      second: { finishReason: "stop", text: "Done." },
      requestCount: 2,
      hasToolResult: true,
    });
  });

  test("sends one request when the provider answers 429", async () => {
    const provider = await startProvider({
      scenario: {
        name: "gateway-429",
        models: ["test-model"],
        rules: [{ when: { stream: true }, fail: 429 }],
      },
    });

    const outcome = await consume(
      gatewayFor(provider.baseURL).streamStep(testModel(), baseRequest())
    );

    expect(provider.requests).toHaveLength(1);
    expect(
      !outcome.finalStep.ok ||
        outcome.finalStep.value.finishReason === "error" ||
        outcome.streamError !== undefined
    ).toBeTruthy();
  });

  test("sends one request when the stream fails after its first chunk", async () => {
    const provider = await startProvider({
      scenario: {
        name: "gateway-mid-stream",
        models: ["test-model"],
        rules: [
          {
            when: { stream: true },
            failMidStream: {
              text: "partial ",
              error: { message: "overloaded" },
            },
          },
        ],
      },
    });

    const outcome = await consume(
      gatewayFor(provider.baseURL).streamStep(testModel(), baseRequest())
    );

    expect(provider.requests).toHaveLength(1);
    expect(textOf(outcome.chunks)).toContain("partial ");
    expect(
      !outcome.finalStep.ok ||
        outcome.finalStep.value.finishReason === "error" ||
        outcome.streamError !== undefined
    ).toBeTruthy();
  });

  test("throws synchronously when the model has no target", () => {
    const gateway = createModelGateway({
      resolve: () => {},
      sessionId: "session-1",
    });

    expect(() => gateway.streamStep(testModel(), baseRequest())).toThrow(
      "model is not configured: test-provider/test-model"
    );
  });
});
