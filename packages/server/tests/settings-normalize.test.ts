import { describe, expect, test } from "vitest";

import {
  normalizeBaseURL,
  normalizeUserSettings,
} from "../src/routers/settings/settings.normalize";
import { USER_SETTINGS_DEFAULTS } from "../src/routers/settings/settings.schema";

/** 旧设置里的一条模型：接入信息在每条上重复。 */
function legacyModel(overrides: Record<string, unknown>) {
  return {
    id: "DeepSeek/deepseek-v4-flash",
    name: "deepseek-v4-flash",
    provider: "DeepSeek",
    model: "deepseek-v4-flash",
    apiUrl: "https://api.deepseek.com",
    apiKey: "sk-test",
    compatibleType: "openai",
    active: true,
    reasoning: true,
    modalities: { input: ["text"], output: ["text"] },
    limit: { context: 65_536 },
    ...overrides,
  };
}

describe("API 地址规范化", () => {
  test("去掉协议追加的那段路径", () => {
    expect(
      normalizeBaseURL(
        "https://api.deepseek.com/v1/chat/completions",
        "chat-completions"
      )
    ).toBe("https://api.deepseek.com/v1");
    expect(
      normalizeBaseURL("https://api.openai.com/v1/responses", "responses")
    ).toBe("https://api.openai.com/v1");
  });

  test("补上协议、去掉尾部斜杠", () => {
    expect(normalizeBaseURL("api.example.com/v1/", "chat-completions")).toBe(
      "https://api.example.com/v1"
    );
  });

  test("路径里的 /responses 保留，只去掉结尾的那一段", () => {
    expect(normalizeBaseURL("https://x.dev/responses-proxy", "responses")).toBe(
      "https://x.dev/responses-proxy"
    );
  });

  test("removes the paths of Anthropic Messages and Gemini Interactions", () => {
    expect(
      normalizeBaseURL("https://api.anthropic.com/v1/messages", "messages")
    ).toBe("https://api.anthropic.com/v1");
    expect(
      normalizeBaseURL(
        "https://generativelanguage.googleapis.com/v1beta/interactions",
        "interactions"
      )
    ).toBe("https://generativelanguage.googleapis.com/v1beta");
  });
});

describe("旧设置归一化", () => {
  test("同一供应商的多条模型归并成一条供应商", () => {
    const settings = normalizeUserSettings(
      {
        models: [
          legacyModel({}),
          legacyModel({
            id: "DeepSeek/deepseek-v4-pro",
            name: "deepseek-v4-pro",
            model: "deepseek-v4-pro",
          }),
        ],
      },
      USER_SETTINGS_DEFAULTS
    );

    expect(settings.providers).toHaveLength(1);
    expect(settings.providers[0]?.id).toBe("deepseek");
    expect(
      settings.providers[0]?.models.map((model) => model.id)
    ).toStrictEqual(["deepseek-v4-flash", "deepseek-v4-pro"]);
  });

  test("地址或密钥不同的记录是两条供应商", () => {
    const settings = normalizeUserSettings(
      {
        models: [
          legacyModel({}),
          legacyModel({ id: "Other/x", provider: "Other", model: "x" }),
        ],
      },
      USER_SETTINGS_DEFAULTS
    );

    expect(settings.providers).toHaveLength(2);
    expect(settings.providers.map((provider) => provider.id)).toStrictEqual([
      "deepseek",
      "other",
    ]);
  });

  test("模型 id 取 model 字段，不信旧 id 的前缀", () => {
    const settings = normalizeUserSettings(
      {
        models: [
          legacyModel({
            id: "Maas/ling-3.0-flash-sante",
            provider: "AntGroup",
            model: "ling-3.0-flash-sante",
          }),
        ],
      },
      USER_SETTINGS_DEFAULTS
    );

    expect(settings.providers[0]?.id).toBe("antgroup");
    expect(settings.providers[0]?.models[0]?.id).toBe("ling-3.0-flash-sante");
  });

  test("旧的字符串默认模型按第一个斜杠拆开并校验", () => {
    const settings = normalizeUserSettings(
      {
        models: [legacyModel({})],
        defaultModel: "deepseek/deepseek-v4-flash",
      },
      USER_SETTINGS_DEFAULTS
    );

    expect(settings.defaultModel).toStrictEqual({
      providerId: "deepseek",
      modelId: "deepseek-v4-flash",
    });
  });

  test("指向不存在的模型时默认模型置空", () => {
    const settings = normalizeUserSettings(
      { models: [legacyModel({})], defaultModel: "nope/nope" },
      USER_SETTINGS_DEFAULTS
    );

    expect(settings.defaultModel).toBeNull();
  });

  test("已经是新形状时原样通过，并且幂等", () => {
    const once = normalizeUserSettings(
      {
        providers: [
          {
            id: "openai",
            name: "OpenAI",
            protocol: "responses",
            baseURL: "https://api.openai.com/v1/",
            apiKey: "sk-test",
            active: true,
            models: [
              {
                id: "gpt-5.5",
                name: "GPT-5.5",
                active: true,
                reasoning: true,
                modalities: { input: ["text"], output: ["text"] },
                limit: { context: 400_000 },
              },
            ],
          },
        ],
        defaultModel: { providerId: "openai", modelId: "gpt-5.5" },
      },
      USER_SETTINGS_DEFAULTS
    );
    const twice = normalizeUserSettings(once, USER_SETTINGS_DEFAULTS);

    expect(twice).toStrictEqual(once);
    expect(once.providers[0]?.baseURL).toBe("https://api.openai.com/v1");
  });

  test("drops a provider with an old protocol name instead of migrating it", () => {
    const settings = normalizeUserSettings(
      {
        providers: [
          {
            id: "old",
            name: "Old",
            protocol: "openai-chat",
            baseURL: "https://api.example.com/v1",
            apiKey: "sk-old",
            active: true,
            models: [{ id: "old-model", name: "Old Model", active: true }],
          },
          {
            id: "current",
            name: "Current",
            protocol: "responses",
            baseURL: "https://api.example.com/v1",
            apiKey: "sk-current",
            active: true,
            models: [],
          },
        ],
        defaultModel: { providerId: "old", modelId: "old-model" },
      },
      USER_SETTINGS_DEFAULTS
    );

    expect(settings.providers.map((provider) => provider.id)).toStrictEqual([
      "current",
    ]);
    expect(settings.defaultModel).toBeNull();
  });

  test("同时写着密钥和引用的行留下密钥，不整条丢掉", () => {
    const settings = normalizeUserSettings(
      {
        providers: [
          {
            id: "openai",
            name: "OpenAI",
            protocol: "chat-completions",
            baseURL: "https://api.openai.com/v1",
            apiKey: "sk-stored",
            apiKeyEnv: "AIFY_PROVIDER_KEY_OPENAI",
            active: true,
            models: [{ id: "gpt-5.5", name: "GPT-5.5", active: true }],
          },
        ],
      },
      USER_SETTINGS_DEFAULTS
    );

    expect(settings.providers).toHaveLength(1);
    expect(settings.providers[0]?.apiKey).toBe("sk-stored");
    expect(settings.providers[0]?.apiKeyEnv).toBeUndefined();
    expect(settings.providers[0]?.models).toHaveLength(1);
  });

  test("环境变量引用原样留下，并且幂等", () => {
    const once = normalizeUserSettings(
      {
        providers: [
          {
            id: "openai",
            name: "OpenAI",
            protocol: "chat-completions",
            baseURL: "https://api.openai.com/v1",
            apiKey: "",
            apiKeyEnv: "AIFY_PROVIDER_KEY_OPENAI",
            active: true,
            models: [{ id: "gpt-5.5", name: "GPT-5.5", active: true }],
          },
        ],
      },
      USER_SETTINGS_DEFAULTS
    );
    const twice = normalizeUserSettings(once, USER_SETTINGS_DEFAULTS);

    expect(once.providers[0]?.apiKeyEnv).toBe("AIFY_PROVIDER_KEY_OPENAI");
    expect(once.providers[0]?.apiKey).toBe("");
    expect(twice).toStrictEqual(once);
  });

  test("同名的两条供应商不会撞 id", () => {
    const settings = normalizeUserSettings(
      {
        providers: [
          {
            id: "custom",
            name: "Custom",
            protocol: "chat-completions",
            baseURL: "https://a.dev/v1",
            apiKey: "",
            active: true,
            models: [],
          },
          {
            id: "custom",
            name: "Custom",
            protocol: "chat-completions",
            baseURL: "https://b.dev/v1",
            apiKey: "",
            active: true,
            models: [],
          },
        ],
      },
      USER_SETTINGS_DEFAULTS
    );

    expect(settings.providers.map((provider) => provider.id)).toStrictEqual([
      "custom",
      "custom-2",
    ]);
  });
});

describe("时区", () => {
  test("留下的必须是可用的 IANA 名字", () => {
    const settings = normalizeUserSettings(
      { timeZone: "Europe/Berlin" },
      USER_SETTINGS_DEFAULTS
    );

    expect(settings.timeZone).toBe("Europe/Berlin");
  });

  test("读不懂的值当作没配，回落宿主", () => {
    const settings = normalizeUserSettings(
      { timeZone: "Mars/Olympus" },
      USER_SETTINGS_DEFAULTS
    );

    expect(settings.timeZone).toBeNull();
  });

  test("缺字段的旧设置补成 null", () => {
    const settings = normalizeUserSettings({}, USER_SETTINGS_DEFAULTS);

    expect(settings.timeZone).toBeNull();
  });
});

describe("disabledGlobalSkills", () => {
  test("defaults missing field to an empty array", () => {
    const settings = normalizeUserSettings({}, USER_SETTINGS_DEFAULTS);

    expect(settings.disabledGlobalSkills).toStrictEqual([]);
  });

  test("trims, drops empty entries, deduplicates, and sorts names", () => {
    const settings = normalizeUserSettings(
      {
        disabledGlobalSkills: ["beta", "", "  ", "alpha", " beta ", 42, null],
      },
      USER_SETTINGS_DEFAULTS
    );

    expect(settings.disabledGlobalSkills).toStrictEqual(["alpha", "beta"]);
  });

  test("falls back to empty array when stored value is not an array", () => {
    const settings = normalizeUserSettings(
      { disabledGlobalSkills: "alpha" },
      USER_SETTINGS_DEFAULTS
    );

    expect(settings.disabledGlobalSkills).toStrictEqual([]);
  });
});
