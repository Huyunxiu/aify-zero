import { afterEach, describe, expect, test, vi } from "vitest";

import { fetchModelList } from "../src/routers/settings/model-list";

const ENV = "AIFY_PROVIDER_KEY_LIST";

function respond(payload: unknown): Promise<Response> {
  return Promise.resolve(Response.json(payload));
}

describe("供应商模型列表", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  test("读 OpenRouter 的 data 形状", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        respond({
          data: [
            {
              id: "vendor/model",
              name: "Vendor Model",
              context_length: 200_000,
              architecture: {
                input_modalities: ["text", "image"],
                output_modalities: ["text"],
              },
              top_provider: { context_length: 200_000 },
            },
          ],
        })
      )
    );

    await expect(
      fetchModelList({
        baseURL: "https://openrouter.ai/api/v1",
        protocol: "chat-completions",
        apiKey: "k",
      })
    ).resolves.toStrictEqual([
      {
        id: "vendor/model",
        name: "Vendor Model",
        context: 200_000,
        input: ["text", "image"],
        output: ["text"],
      },
    ]);
  });

  test("读 OpenCode 的 limit 和 MIME 模态", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        respond({
          object: "list",
          data: [
            {
              id: "glm-5.3-flash",
              name: "GLM 5.3 Flash",
              limit: { context: 1_000_000 },
              modalities: {
                input: [
                  "text",
                  "image/jpeg",
                  "image/png",
                  "audio/wav",
                  "video/mp4",
                  "application/pdf",
                ],
                output: ["text"],
              },
            },
          ],
        })
      )
    );

    await expect(
      fetchModelList({
        baseURL: "https://opencode.ai/zen/go/v1",
        protocol: "chat-completions",
        apiKey: "k",
      })
    ).resolves.toStrictEqual([
      {
        id: "glm-5.3-flash",
        name: "GLM 5.3 Flash",
        context: 1_000_000,
        input: ["text", "image", "audio", "video", "pdf"],
        output: ["text"],
      },
    ]);
  });

  test("顶层数组和 model 字段也能读", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        respond([
          { model: "b-model", display_name: "B Model" },
          { name: "a-model" },
        ])
      )
    );

    await expect(
      fetchModelList({
        baseURL: "https://gateway.test/v1",
        protocol: "chat-completions",
        apiKey: "k",
      })
    ).resolves.toStrictEqual([
      { id: "a-model", name: "a-model" },
      { id: "b-model", name: "B Model" },
    ]);
  });

  test("reads the reasoning capability from the list response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        respond({
          data: [
            { id: "direct", name: "Direct", reasoning: true },
            {
              id: "capabilities",
              name: "Capabilities",
              capabilities: { reasoning: true },
            },
            {
              id: "parameter",
              name: "Parameter",
              supported_parameters: ["tools", "reasoning"],
            },
            {
              id: "explicit-false",
              name: "Explicit false",
              reasoning: false,
              supported_parameters: ["reasoning"],
            },
            {
              id: "levels",
              name: "Levels",
              reasoning_levels: ["low", "high"],
            },
            {
              id: "supported-levels",
              name: "Supported levels",
              supported_reasoning_levels: [{ effort: "high" }],
            },
            { id: "unknown", name: "Unknown" },
          ],
        })
      )
    );

    await expect(
      fetchModelList({
        baseURL: "https://x.test/v1",
        protocol: "chat-completions",
        apiKey: "k",
      })
    ).resolves.toStrictEqual([
      { id: "capabilities", name: "Capabilities", reasoning: true },
      { id: "direct", name: "Direct", reasoning: true },
      { id: "explicit-false", name: "Explicit false", reasoning: false },
      { id: "levels", name: "Levels", reasoning: true },
      { id: "parameter", name: "Parameter", reasoning: true },
      {
        id: "supported-levels",
        name: "Supported levels",
        reasoning: true,
      },
      { id: "unknown", name: "Unknown" },
    ]);
  });

  test("reads context from max_input_tokens when other context fields are absent", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        respond({
          data: [
            {
              id: "max-input",
              name: "Max input",
              max_input_tokens: 128_000,
            },
          ],
        })
      )
    );

    await expect(
      fetchModelList({
        baseURL: "https://x.test/v1",
        protocol: "chat-completions",
        apiKey: "k",
      })
    ).resolves.toStrictEqual([
      { id: "max-input", name: "Max input", context: 128_000 },
    ]);
  });

  test("keeps only models that declare the selected protocol in native_endpoints", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        respond({
          data: [
            {
              id: "all",
              name: "All",
              native_endpoints: [
                "/v1/chat/completions",
                "/v1/responses",
                "/v1/messages",
              ],
            },
            {
              id: "responses-only",
              name: "Responses only",
              native_endpoints: ["/v1/responses"],
            },
            {
              id: "messages-only",
              name: "Messages only",
              native_endpoints: ["/v1/messages"],
            },
            { id: "unknown", name: "Unknown" },
          ],
        })
      )
    );

    const chat = await fetchModelList({
      baseURL: "https://x.test/v1",
      protocol: "chat-completions",
      apiKey: "k",
    });
    const responses = await fetchModelList({
      baseURL: "https://x.test/v1",
      protocol: "responses",
      apiKey: "k",
    });
    const messages = await fetchModelList({
      baseURL: "https://x.test/v1",
      protocol: "messages",
      apiKey: "k",
    });

    expect(chat.map((model) => model.id)).toStrictEqual(["all", "unknown"]);
    expect(responses.map((model) => model.id)).toStrictEqual([
      "all",
      "responses-only",
      "unknown",
    ]);
    expect(messages.map((model) => model.id)).toStrictEqual([
      "all",
      "messages-only",
      "unknown",
    ]);
  });

  test("reads OpenRouter endpoints and drops models without the selected protocol", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        respond({
          data: [
            {
              id: "openrouter-chat",
              name: "OpenRouter chat",
              endpoints: ["/api/v1/chat/completions", "/api/v1/messages"],
            },
            {
              id: "openrouter-responses",
              name: "OpenRouter responses",
              endpoints: ["/api/v1/responses"],
            },
            {
              id: "openrouter-batch",
              name: "OpenRouter batch",
              endpoints: ["/api/v1/batches"],
            },
            {
              id: "openrouter-legacy",
              name: "OpenRouter legacy",
              endpoints: ["/api/v1/completions"],
            },
          ],
        })
      )
    );

    const chat = await fetchModelList({
      baseURL: "https://openrouter.ai/api/v1",
      protocol: "chat-completions",
      apiKey: "k",
    });
    const responses = await fetchModelList({
      baseURL: "https://openrouter.ai/api/v1",
      protocol: "responses",
      apiKey: "k",
    });

    expect(chat.map((model) => model.id)).toStrictEqual(["openrouter-chat"]);
    expect(responses.map((model) => model.id)).toStrictEqual([
      "openrouter-responses",
    ]);
  });

  test("reads OpenCode api keys, model types, and nested reasoning", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        respond({
          data: [
            {
              id: "chat-only",
              name: "Chat only",
              type: "chat",
              api: { "chat-completions": { base_url: "https://x.test/v1" } },
              capabilities: {
                reasoning: { supported: true, effort: ["high"] },
              },
              limit: { context: 1_000_000 },
            },
            {
              id: "both",
              name: "Both",
              type: "chat",
              api: {
                "chat-completions": { base_url: "https://x.test/v1" },
                messages: { base_url: "https://x.test/anthropic" },
              },
            },
            {
              id: "responses-only",
              name: "Responses only",
              type: "chat",
              api: { responses: { base_url: "https://x.test/v1" } },
              capabilities: { reasoning: { supported: false } },
              supported_parameters: ["reasoning"],
            },
            {
              id: "embedding",
              name: "Embedding",
              type: "embedding",
              api: { "chat-completions": { base_url: "https://x.test/v1" } },
            },
            {
              id: "decision",
              name: "Decision",
              type: "decision",
              api: { "chat-completions": { base_url: "https://x.test/v1" } },
            },
            {
              id: "gemini",
              displayName: "Gemini",
              type: "chat",
              api: {
                "generate-content": { base_url: "https://x.test/google" },
                interactions: { base_url: "https://x.test/google" },
              },
              capabilities: { reasoning: { supported: true } },
            },
          ],
        })
      )
    );

    await expect(
      fetchModelList({
        baseURL: "https://x.test/v1",
        protocol: "chat-completions",
        apiKey: "k",
      })
    ).resolves.toStrictEqual([
      { id: "both", name: "Both" },
      {
        id: "chat-only",
        name: "Chat only",
        context: 1_000_000,
        reasoning: true,
      },
    ]);
    await expect(
      fetchModelList({
        baseURL: "https://x.test/v1",
        protocol: "responses",
        apiKey: "k",
      })
    ).resolves.toStrictEqual([
      {
        id: "responses-only",
        name: "Responses only",
        reasoning: false,
      },
    ]);
    await expect(
      fetchModelList({
        baseURL: "https://x.test/v1beta",
        protocol: "interactions",
        apiKey: "k",
      })
    ).resolves.toStrictEqual([
      { id: "gemini", name: "Gemini", reasoning: true },
    ]);
  });

  test("reports when no model supports the selected protocol", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        respond({
          data: [
            {
              id: "embedding",
              name: "Embedding",
              type: "embedding",
              api: { "chat-completions": { base_url: "https://x.test/v1" } },
            },
          ],
        })
      )
    );

    await expect(
      fetchModelList({
        baseURL: "https://x.test/v1",
        protocol: "chat-completions",
        apiKey: "k",
      })
    ).rejects.toThrow("no models for this protocol");
  });

  test("指名环境变量时，密钥来自环境", async () => {
    let sent: Record<string, string> | undefined;
    const fetchMock = vi.fn<
      (
        url: string,
        init?: { headers?: Record<string, string> }
      ) => Promise<Response>
    >((_url, init) => {
      sent = init?.headers;
      return respond({ data: [{ id: "m", name: "M" }] });
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv(ENV, "env-key");

    await fetchModelList({
      baseURL: "https://x.test/v1",
      protocol: "chat-completions",
      apiKeyEnv: ENV,
    });

    expect(sent?.Authorization).toBe("Bearer env-key");
  });

  test("变量为空时点名这个变量", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => respond({ data: [] }))
    );

    await expect(
      fetchModelList({
        baseURL: "https://x.test/v1",
        protocol: "chat-completions",
        apiKeyEnv: ENV,
      })
    ).rejects.toThrow(ENV);
  });

  test("reads every page of the Anthropic Messages list with x-api-key", async () => {
    const requests: { url: string; headers: Headers }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        requests.push({ url, headers: new Headers(init?.headers) });
        return Promise.resolve(
          Response.json(
            requests.length === 1
              ? {
                  data: [{ id: "claude-a", display_name: "Claude A" }],
                  has_more: true,
                  last_id: "claude-a",
                }
              : {
                  data: [{ id: "claude-b", display_name: "Claude B" }],
                  has_more: false,
                  last_id: "claude-b",
                }
          )
        );
      })
    );

    await expect(
      fetchModelList({
        baseURL: "https://api.anthropic.com/v1",
        protocol: "messages",
        apiKey: "sk-ant",
      })
    ).resolves.toStrictEqual([
      { id: "claude-a", name: "Claude A" },
      { id: "claude-b", name: "Claude B" },
    ]);

    expect(requests).toHaveLength(2);
    expect(
      requests.map(({ url }) => {
        const parsed = new URL(url);
        return {
          path: parsed.pathname,
          limit: parsed.searchParams.get("limit"),
          after: parsed.searchParams.get("after_id"),
        };
      })
    ).toStrictEqual([
      { path: "/v1/models", limit: "1000", after: null },
      { path: "/v1/models", limit: "1000", after: "claude-a" },
    ]);
    expect(
      requests.map(({ headers }) => ({
        apiKey: headers.get("x-api-key"),
        version: headers.get("anthropic-version"),
        authorization: headers.get("authorization"),
      }))
    ).toStrictEqual([
      {
        apiKey: "sk-ant",
        version: "2023-06-01",
        authorization: null,
      },
      {
        apiKey: "sk-ant",
        version: "2023-06-01",
        authorization: null,
      },
    ]);
  });

  test("reads every page of the Gemini Interactions list with x-goog-api-key", async () => {
    const requests: { url: string; headers: Headers }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        requests.push({ url, headers: new Headers(init?.headers) });
        return Promise.resolve(
          Response.json(
            requests.length === 1
              ? {
                  models: [
                    {
                      name: "models/gemini-b",
                      displayName: "Gemini B",
                      inputTokenLimit: 1_048_576,
                      inputModalities: ["TEXT", "IMAGE"],
                      outputModalities: ["TEXT"],
                    },
                  ],
                  nextPageToken: "page-2",
                }
              : {
                  models: [
                    {
                      name: "models/gemini-a",
                      displayName: "Gemini A",
                      inputTokenLimit: 1_000_000,
                      inputModalities: ["TEXT"],
                      outputModalities: ["TEXT"],
                    },
                  ],
                }
          )
        );
      })
    );

    await expect(
      fetchModelList({
        baseURL: "https://generativelanguage.googleapis.com/v1beta",
        protocol: "interactions",
        apiKey: "AIza",
      })
    ).resolves.toStrictEqual([
      {
        id: "gemini-a",
        name: "Gemini A",
        context: 1_000_000,
        input: ["text"],
        output: ["text"],
      },
      {
        id: "gemini-b",
        name: "Gemini B",
        context: 1_048_576,
        input: ["text", "image"],
        output: ["text"],
      },
    ]);

    expect(requests).toHaveLength(2);
    expect(
      requests.map(({ url }) => {
        const parsed = new URL(url);
        return {
          path: parsed.pathname,
          pageSize: parsed.searchParams.get("pageSize"),
          pageToken: parsed.searchParams.get("pageToken"),
        };
      })
    ).toStrictEqual([
      { path: "/v1beta/models", pageSize: "1000", pageToken: null },
      { path: "/v1beta/models", pageSize: "1000", pageToken: "page-2" },
    ]);
    expect(
      requests.map(({ headers }) => ({
        apiKey: headers.get("x-goog-api-key"),
        authorization: headers.get("authorization"),
      }))
    ).toStrictEqual([
      { apiKey: "AIza", authorization: null },
      { apiKey: "AIza", authorization: null },
    ]);
  });

  test("uses an explicit auth header before the same default header", async () => {
    const sent: Headers[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        sent.push(new Headers(init?.headers));
        return Promise.resolve(
          Response.json(
            url.includes("generativelanguage.googleapis.com")
              ? {
                  models: [
                    { name: "models/gemini-a", displayName: "Gemini A" },
                  ],
                }
              : { data: [{ id: "claude-a", display_name: "Claude A" }] }
          )
        );
      })
    );

    await fetchModelList({
      baseURL: "https://api.openai.com/v1",
      protocol: "chat-completions",
      apiKey: "provider-key",
      headers: { Authorization: "Bearer custom" },
    });
    await fetchModelList({
      baseURL: "https://api.anthropic.com/v1",
      protocol: "messages",
      apiKey: "provider-key",
      headers: {
        "x-api-key": "custom-key",
        "anthropic-version": "custom-version",
      },
    });
    await fetchModelList({
      baseURL: "https://generativelanguage.googleapis.com/v1beta",
      protocol: "interactions",
      apiKey: "provider-key",
      headers: { "X-Goog-Api-Key": "custom-google" },
    });

    expect(
      sent.map((headers) => ({
        apiKey: headers.get("x-api-key"),
        anthropicVersion: headers.get("anthropic-version"),
        googleKey: headers.get("x-goog-api-key"),
        authorization: headers.get("authorization"),
      }))
    ).toStrictEqual([
      {
        apiKey: null,
        anthropicVersion: null,
        googleKey: null,
        authorization: "Bearer custom",
      },
      {
        apiKey: "custom-key",
        anthropicVersion: "custom-version",
        googleKey: null,
        authorization: null,
      },
      {
        apiKey: null,
        anthropicVersion: null,
        googleKey: "custom-google",
        authorization: null,
      },
    ]);
  });

  test("stops a Gemini list when a page token returns after another page", async () => {
    let calls = 0;
    const tokens = ["page-a", "page-b", "page-a"];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        calls += 1;
        return Promise.resolve(
          Response.json({
            models: [
              {
                name: `models/gemini-${calls}`,
                displayName: `Gemini ${calls}`,
              },
            ],
            nextPageToken: tokens[calls - 1],
          })
        );
      })
    );

    const models = await fetchModelList({
      baseURL: "https://generativelanguage.googleapis.com/v1beta",
      protocol: "interactions",
      apiKey: "AIza",
    });

    expect(calls).toBe(3);
    expect(models.map((model) => model.id)).toStrictEqual([
      "gemini-1",
      "gemini-2",
      "gemini-3",
    ]);
  });

  test("stops a Gemini list after ten pages", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        calls += 1;
        return Promise.resolve(
          Response.json({
            models: [
              {
                name: `models/gemini-${calls}`,
                displayName: `Gemini ${calls}`,
              },
            ],
            nextPageToken: `page-${calls}`,
          })
        );
      })
    );

    const models = await fetchModelList({
      baseURL: "https://generativelanguage.googleapis.com/v1beta",
      protocol: "interactions",
      apiKey: "AIza",
    });

    expect(calls).toBe(10);
    expect(models).toHaveLength(10);
  });
});
