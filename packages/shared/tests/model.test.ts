import { describe, expect, test } from "vitest";

import {
  MODEL_PROTOCOLS,
  MODEL_PROTOCOL_PATHS,
  normalizeProviderURL,
  PROVIDER_PRESETS,
  providerPresetBaseURL,
  providerPresetForURL,
  providerPresetProtocol,
} from "../src/model";

const chatOnly = (baseURL: string) => [
  { protocol: "chat-completions" as const, baseURL },
];

describe("model protocols", () => {
  test("lists the four supported request formats", () => {
    expect(MODEL_PROTOCOLS).toStrictEqual([
      "chat-completions",
      "responses",
      "messages",
      "interactions",
    ]);
  });

  test("each protocol appends its own path to the base API URL", () => {
    expect(MODEL_PROTOCOL_PATHS).toStrictEqual({
      "chat-completions": "/chat/completions",
      responses: "/responses",
      messages: "/messages",
      interactions: "/interactions",
    });
  });
});

describe("provider presets", () => {
  test("each preset supports its default protocol with one API URL", () => {
    for (const preset of PROVIDER_PRESETS) {
      const protocols = preset.protocols.map((entry) => entry.protocol);

      expect(protocols).toContain(preset.defaultProtocol);
      expect(new Set(protocols).size).toBe(protocols.length);
      for (const entry of preset.protocols) {
        expect(entry.baseURL.trim().length).toBeGreaterThan(0);
      }
    }
  });

  test("lists the protocols and URLs of each service", () => {
    const entries = PROVIDER_PRESETS.map((preset) => ({
      id: preset.id,
      defaultProtocol: preset.defaultProtocol,
      protocols: preset.protocols,
    }));
    expect(entries).toStrictEqual([
      {
        id: "openrouter",
        defaultProtocol: "chat-completions",
        protocols: [
          {
            protocol: "chat-completions",
            baseURL: "https://openrouter.ai/api/v1",
          },
          { protocol: "responses", baseURL: "https://openrouter.ai/api/v1" },
          { protocol: "messages", baseURL: "https://openrouter.ai/api/v1" },
        ],
      },
      {
        id: "opencode-zen",
        defaultProtocol: "chat-completions",
        protocols: chatOnly("https://opencode.ai/zen/v1"),
      },
      {
        id: "opencode-go",
        defaultProtocol: "chat-completions",
        protocols: chatOnly("https://opencode.ai/zen/go/v1"),
      },
      {
        id: "deepseek",
        defaultProtocol: "chat-completions",
        protocols: [
          { protocol: "chat-completions", baseURL: "https://api.deepseek.com" },
          { protocol: "responses", baseURL: "https://api.deepseek.com" },
          {
            protocol: "messages",
            baseURL: "https://api.deepseek.com/anthropic/v1",
          },
        ],
      },
      {
        id: "openai",
        defaultProtocol: "responses",
        protocols: [
          { protocol: "responses", baseURL: "https://api.openai.com/v1" },
          {
            protocol: "chat-completions",
            baseURL: "https://api.openai.com/v1",
          },
        ],
      },
      {
        id: "google",
        defaultProtocol: "interactions",
        protocols: [
          {
            protocol: "interactions",
            baseURL: "https://generativelanguage.googleapis.com/v1beta",
          },
        ],
      },
      {
        id: "anthropic",
        defaultProtocol: "messages",
        protocols: [
          { protocol: "messages", baseURL: "https://api.anthropic.com/v1" },
        ],
      },
      {
        id: "zhipu",
        defaultProtocol: "chat-completions",
        protocols: chatOnly("https://open.bigmodel.cn/api/paas/v4"),
      },
      {
        id: "moonshot",
        defaultProtocol: "chat-completions",
        protocols: chatOnly("https://api.moonshot.cn/v1"),
      },
      {
        id: "volcengine",
        defaultProtocol: "chat-completions",
        protocols: chatOnly("https://ark.cn-beijing.volces.com/api/v3"),
      },
      {
        id: "tencent",
        defaultProtocol: "chat-completions",
        protocols: chatOnly("https://tokenhub.tencentmaas.com/v1"),
      },
    ]);
  });

  test("finds the preset of an API URL and its protocol-specific URL", () => {
    expect(
      normalizeProviderURL(" https://api.deepseek.com/anthropic/v1/ ")
    ).toBe("https://api.deepseek.com/anthropic/v1");
    expect(
      providerPresetForURL("https://api.deepseek.com/anthropic/v1/")?.id
    ).toBe("deepseek");
    expect(
      providerPresetBaseURL(
        PROVIDER_PRESETS.find((preset) => preset.id === "deepseek")!,
        "messages"
      )
    ).toBe("https://api.deepseek.com/anthropic/v1");
  });

  test("has no protocol-specific URL for a protocol the preset does not support", () => {
    const google = PROVIDER_PRESETS.find((preset) => preset.id === "google")!;

    expect(providerPresetProtocol(google, "chat-completions")).toBeUndefined();
  });
});
