/**
 * 模型调用协议。
 *
 * 一个供应商只用一种协议；同一家要用两种就配两条供应商。
 */
export const MODEL_PROTOCOLS = [
  "chat-completions",
  "responses",
  "messages",
  "interactions",
] as const;

export type ModelProtocol = (typeof MODEL_PROTOCOLS)[number];

/** The path that each protocol adds after the API URL. */
export const MODEL_PROTOCOL_PATHS: Record<ModelProtocol, string> = {
  "chat-completions": "/chat/completions",
  responses: "/responses",
  messages: "/messages",
  interactions: "/interactions",
};

/** The image key that each protocol gives a provider. A new protocol must add its key. */
export const PROTOCOL_ICONS: Record<ModelProtocol, string> = {
  "chat-completions": "openai",
  responses: "openai",
  messages: "claude-color",
  interactions: "gemini-color",
};

/**
 * 唯一确定一个可调用模型的引用。
 *
 * 不用 `"provider/model"` 字符串：OpenRouter 一类供应商的模型 id 自带 `/`，
 * 拼接会产生歧义。
 */
export interface ModelRef {
  providerId: string;
  modelId: string;
}

export function modelSupportsReasoning(model: {
  reasoning?: boolean;
}): boolean {
  return model.reasoning === true;
}

export function modelAcceptsImage(model: {
  modalities?: { input: readonly string[] };
}): boolean {
  return model.modalities?.input.includes("image") === true;
}

/** 名字 → id。只留小写字母、数字和连字符：id 会出现在引用和 metadata 里。 */
export function slugifyProviderId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "provider";
}

/** The API URL and request format of one protocol that a preset supports. */
export interface ProviderPresetProtocol {
  readonly protocol: ModelProtocol;
  readonly baseURL: string;
}

/** A built-in template for a new provider: its protocols, URLs, and links. */
export interface ProviderPreset {
  id: string;
  name: string;
  /** 界面用的品牌图标键，对应 UI 里的图标表。 */
  icon: string;
  /** The protocols that this service accepts, in the order that the screen lists them. */
  protocols: readonly ProviderPresetProtocol[];
  /** The protocol that a new provider of this service selects first. */
  defaultProtocol: ModelProtocol;
  website: string;
  keysURL: string;
  /** 预设默认要发的请求头。 */
  headers?: Readonly<Record<string, string>>;
}

/** The URL that a preset gives to one protocol, when it supports that protocol. */
export function providerPresetProtocol(
  preset: ProviderPreset,
  protocol: ModelProtocol
): ProviderPresetProtocol | undefined {
  return preset.protocols.find((entry) => entry.protocol === protocol);
}

/** The URL of one protocol, or of the default protocol when no protocol is given. */
export function providerPresetBaseURL(
  preset: ProviderPreset,
  protocol: ModelProtocol = preset.defaultProtocol
): string {
  return providerPresetProtocol(preset, protocol)?.baseURL ?? "";
}

/** Remove outer spaces and trailing slashes from an API URL for comparison. */
export function normalizeProviderURL(baseURL: string): string {
  return baseURL.trim().replace(/\/+$/u, "");
}

/**
 * The preset of an API URL.
 *
 * A service can give the same URL to more than one protocol. Any URL that a preset
 * gives identifies that preset in the edit screen.
 */
export function providerPresetForURL(
  baseURL: string
): ProviderPreset | undefined {
  const wanted = normalizeProviderURL(baseURL);
  if (wanted.length === 0) {
    return undefined;
  }
  return PROVIDER_PRESETS.find((preset) =>
    preset.protocols.some(
      (entry) => normalizeProviderURL(entry.baseURL) === wanted
    )
  );
}

/** 预设清单。顺序即界面上展示的顺序。 */
export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "openrouter",
    name: "OpenRouter",
    icon: "openrouter",
    protocols: [
      {
        protocol: "chat-completions",
        baseURL: "https://openrouter.ai/api/v1",
      },
      { protocol: "responses", baseURL: "https://openrouter.ai/api/v1" },
      { protocol: "messages", baseURL: "https://openrouter.ai/api/v1" },
    ],
    defaultProtocol: "chat-completions",
    website: "https://openrouter.ai",
    keysURL: "https://openrouter.ai/keys",
  },
  {
    id: "opencode-zen",
    name: "OpenCode Zen",
    icon: "opencode",
    protocols: [
      {
        protocol: "chat-completions",
        baseURL: "https://opencode.ai/zen/v1",
      },
    ],
    defaultProtocol: "chat-completions",
    website: "https://opencode.ai/docs/zen",
    keysURL: "https://opencode.ai/auth",
  },
  {
    id: "opencode-go",
    name: "OpenCode Go",
    icon: "opencode",
    protocols: [
      {
        protocol: "chat-completions",
        baseURL: "https://opencode.ai/zen/go/v1",
      },
    ],
    defaultProtocol: "chat-completions",
    website: "https://opencode.ai/docs/go",
    keysURL: "https://opencode.ai/auth",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    icon: "deepseek-color",
    protocols: [
      {
        protocol: "chat-completions",
        baseURL: "https://api.deepseek.com",
      },
      { protocol: "responses", baseURL: "https://api.deepseek.com" },
      {
        protocol: "messages",
        baseURL: "https://api.deepseek.com/anthropic/v1",
      },
    ],
    defaultProtocol: "chat-completions",
    website: "https://platform.deepseek.com",
    keysURL: "https://platform.deepseek.com/api_keys",
  },
  {
    id: "openai",
    name: "OpenAI",
    icon: "openai",
    protocols: [
      { protocol: "responses", baseURL: "https://api.openai.com/v1" },
      {
        protocol: "chat-completions",
        baseURL: "https://api.openai.com/v1",
      },
    ],
    defaultProtocol: "responses",
    website: "https://platform.openai.com",
    keysURL: "https://platform.openai.com/api-keys",
  },
  {
    id: "google",
    name: "Google Gemini",
    icon: "gemini-color",
    protocols: [
      {
        protocol: "interactions",
        baseURL: "https://generativelanguage.googleapis.com/v1beta",
      },
    ],
    defaultProtocol: "interactions",
    website: "https://ai.google.dev",
    keysURL: "https://aistudio.google.com/apikey",
  },
  {
    id: "anthropic",
    name: "Anthropic",
    icon: "claude-color",
    protocols: [
      { protocol: "messages", baseURL: "https://api.anthropic.com/v1" },
    ],
    defaultProtocol: "messages",
    website: "https://docs.anthropic.com",
    keysURL: "https://console.anthropic.com/settings/keys",
  },
  {
    id: "zhipu",
    name: "智谱 AI",
    icon: "zhipu-color",
    protocols: [
      {
        protocol: "chat-completions",
        baseURL: "https://open.bigmodel.cn/api/paas/v4",
      },
    ],
    defaultProtocol: "chat-completions",
    website: "https://open.bigmodel.cn",
    keysURL: "https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys",
  },
  {
    id: "moonshot",
    name: "Kimi",
    icon: "kimi",
    protocols: [
      {
        protocol: "chat-completions",
        baseURL: "https://api.moonshot.cn/v1",
      },
    ],
    defaultProtocol: "chat-completions",
    website: "https://platform.moonshot.cn",
    keysURL: "https://platform.moonshot.cn/console/api-keys",
  },
  {
    id: "volcengine",
    name: "火山方舟",
    icon: "volcengine-color",
    protocols: [
      {
        protocol: "chat-completions",
        baseURL: "https://ark.cn-beijing.volces.com/api/v3",
      },
    ],
    defaultProtocol: "chat-completions",
    website: "https://www.volcengine.com/product/ark",
    keysURL: "https://ark.volcengine.com/region:cn-beijing/apikey",
  },
  {
    id: "tencent",
    name: "腾讯云 TokenHub",
    icon: "tencentcloud-color",
    protocols: [
      {
        protocol: "chat-completions",
        baseURL: "https://tokenhub.tencentmaas.com/v1",
      },
    ],
    defaultProtocol: "chat-completions",
    website: "https://cloud.tencent.com/document/product/1823",
    keysURL: "https://console.cloud.tencent.com/tokenhub/apikey",
  },
];
