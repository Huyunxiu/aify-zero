import type { ModelProtocol } from "@workspace/shared/model";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { StreamStepResult } from "../../src/kernel/model-gateway.js";
import { createModelGateway } from "../../src/model/gateway.js";
import { testModel } from "../helpers/model-target.js";

interface CapturedRequest {
  readonly url: string;
  readonly headers: Headers;
  readonly body: string;
}

const consume = async (result: StreamStepResult): Promise<void> => {
  await Promise.all([
    result.finalStep.then(
      () => undefined,
      () => undefined
    ),
    result.responseMessages.then(
      () => undefined,
      () => undefined
    ),
    result.stream
      .pipeTo(
        new WritableStream({
          write() {},
        })
      )
      .catch(() => undefined),
  ]);
};

const captureRequest = async (protocol: ModelProtocol) => {
  const baseURL =
    protocol === "interactions"
      ? "http://127.0.0.1:1/v1beta"
      : "http://127.0.0.1:1/v1";
  const requests: CapturedRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      requests.push({
        url,
        headers: new Headers(init?.headers),
        body: typeof init?.body === "string" ? init.body : "",
      });
      return Promise.reject(new Error("stop after the request is captured"));
    })
  );

  const gateway = createModelGateway({
    resolve: (ref) => ({
      ref,
      name: "test-provider",
      protocol,
      baseURL,
      apiKey: "test-key",
      headers: { "x-extra": "one" },
    }),
    sessionId: "session-1",
  });
  await consume(
    gateway.streamStep(testModel("test-model-id"), {
      instructions: "",
      tools: {},
      messages: [{ role: "user", content: "Hi." }],
    })
  );

  return requests;
};

describe("model gateway requests for each protocol", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("sends chat-completions with a bearer key", async () => {
    const [request] = await captureRequest("chat-completions");

    expect({
      url: request?.url,
      authorization: request?.headers.get("authorization"),
      extra: request?.headers.get("x-extra"),
      hasModel: request?.body.includes("test-model-id"),
    }).toStrictEqual({
      url: "http://127.0.0.1:1/v1/chat/completions",
      authorization: "Bearer test-key",
      extra: "one",
      hasModel: true,
    });
  });

  test("sends responses with a bearer key", async () => {
    const [request] = await captureRequest("responses");

    expect({
      url: request?.url,
      authorization: request?.headers.get("authorization"),
      extra: request?.headers.get("x-extra"),
      hasModel: request?.body.includes("test-model-id"),
    }).toStrictEqual({
      url: "http://127.0.0.1:1/v1/responses",
      authorization: "Bearer test-key",
      extra: "one",
      hasModel: true,
    });
  });

  test("sends Anthropic messages with an x-api-key and no bearer key", async () => {
    const [request] = await captureRequest("messages");

    expect({
      url: request?.url,
      apiKey: request?.headers.get("x-api-key"),
      anthropicVersion: request?.headers.get("anthropic-version"),
      authorization: request?.headers.get("authorization"),
      extra: request?.headers.get("x-extra"),
      hasModel: request?.body.includes("test-model-id"),
    }).toStrictEqual({
      url: "http://127.0.0.1:1/v1/messages",
      apiKey: "test-key",
      anthropicVersion: "2023-06-01",
      authorization: null,
      extra: "one",
      hasModel: true,
    });
  });

  test("sends Gemini interactions with x-goog-api-key and no bearer key", async () => {
    const [request] = await captureRequest("interactions");

    expect({
      url: request?.url,
      apiKey: request?.headers.get("x-goog-api-key"),
      authorization: request?.headers.get("authorization"),
      extra: request?.headers.get("x-extra"),
      hasModel: request?.body.includes("test-model-id"),
    }).toStrictEqual({
      url: "http://127.0.0.1:1/v1beta/interactions",
      apiKey: "test-key",
      authorization: null,
      extra: "one",
      hasModel: true,
    });
  });
});
