import { ModelEffort } from "@workspace/shared/constants";
import { streamText, tool } from "ai";
import type * as AiModule from "ai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";

import type { StreamStepRequest } from "../../src/kernel/model-gateway.js";
import { createModelGateway } from "../../src/model/gateway.js";
import { testModel, testResolveModel } from "../helpers/model-target.js";

vi.mock(import("ai"), async (importOriginal) => {
  const actual = await importOriginal<typeof AiModule>();
  return {
    ...actual,
    streamText: vi.fn<
      typeof AiModule.streamText
    >() as unknown as typeof actual.streamText,
  };
});

const streamTextMock = vi.mocked(streamText);

const finalStep = Promise.resolve({} as never);
const responseMessages = Promise.resolve([]);
const stream = new ReadableStream();

const gateway = () =>
  createModelGateway({ resolve: testResolveModel, sessionId: "session-1" });

const baseRequest = (): StreamStepRequest => ({
  instructions: "Be brief.",
  tools: {},
  messages: [{ role: "user", content: "Hi." }],
});

const callOptions = (index = 0) => streamTextMock.mock.calls[index]?.[0];

describe("model gateway stream options", () => {
  beforeEach(() => {
    streamTextMock.mockReset();
    streamTextMock.mockReturnValue({
      stream,
      finalStep,
      responseMessages,
    } as never);
  });

  test("passes the SDK stream and its promises through unchanged", () => {
    const result = gateway().streamStep(testModel(), baseRequest());

    expect(result.stream).toBe(stream);
    expect(result.finalStep).toBe(finalStep);
    expect(result.responseMessages).toBe(responseMessages);
  });

  test("maps all six efforts and no effort to the SDK reasoning level", () => {
    const cases = [
      [undefined, undefined],
      [ModelEffort.Default, "provider-default"],
      [ModelEffort.Off, "none"],
      [ModelEffort.Low, "low"],
      [ModelEffort.Medium, "medium"],
      [ModelEffort.High, "high"],
      [ModelEffort.Ultra, "xhigh"],
    ] as const;

    for (const [index, [effort, reasoning]] of cases.entries()) {
      gateway().streamStep(testModel(), {
        ...baseRequest(),
        ...(effort === undefined ? {} : { effort }),
      });
      expect(callOptions(index)?.reasoning).toBe(reasoning);
    }
  });

  test("stops the SDK after one step", () => {
    gateway().streamStep(testModel(), baseRequest());

    const stopWhen = callOptions()?.stopWhen as unknown as (context: {
      steps: unknown[];
    }) => boolean;

    expect(stopWhen).toBeTypeOf("function");
    expect(stopWhen({ steps: [{}] })).toBeTruthy();
    expect(stopWhen({ steps: [{}, {}] })).toBeFalsy();
  });

  test("builds the SDK model for each target protocol", () => {
    const cases = [
      ["chat-completions", "test-provider.chat"],
      ["responses", "test-provider.responses"],
      ["messages", "test-provider.messages"],
      ["interactions", "test-provider.interactions"],
    ] as const;

    for (const [index, [protocol, providerName]] of cases.entries()) {
      const protocolGateway = createModelGateway({
        resolve: (ref) => ({
          ref,
          name: "test-provider",
          protocol,
          baseURL: "http://127.0.0.1:1",
          apiKey: "test-key",
        }),
        sessionId: "session-1",
      });
      protocolGateway.streamStep(testModel(), baseRequest());
      const model = callOptions(index)?.model as
        | { provider?: string; modelId?: string }
        | undefined;

      expect([model?.provider, model?.modelId]).toStrictEqual([
        providerName,
        "test-model",
      ]);
    }
  });

  test("strips tool execution before the SDK sees the tools", () => {
    const execute = vi.fn<(input: { value: string }) => string>(() => "ok");
    const echo = tool({
      description: "Echo a value.",
      inputSchema: z.object({ value: z.string() }),
      execute,
    });

    gateway().streamStep(testModel(), {
      instructions: "",
      tools: { echo },
      messages: [],
    });

    const tools = callOptions()?.tools as unknown as
      | Record<string, { execute?: unknown }>
      | undefined;
    expect(tools?.echo).toBeDefined();
    expect(tools?.echo?.execute).toBeUndefined();
  });

  test("turns off both SDK retry layers and sends no request-body include", () => {
    gateway().streamStep(testModel(), baseRequest());

    expect({
      maxRetries: callOptions()?.maxRetries,
      streamRetries: callOptions()?.streamRetries,
      include: callOptions()?.include,
    }).toStrictEqual({
      maxRetries: 0,
      streamRetries: 0,
      include: undefined,
    });
  });
});
