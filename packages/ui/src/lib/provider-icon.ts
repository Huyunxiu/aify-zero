import { PROVIDER_PRESETS, PROTOCOL_ICONS } from "@workspace/shared/model";
import type { ModelProtocol } from "@workspace/shared/model";

/** Brand words in a provider name → icon key. Order is priority. */
const PROVIDER_ALIASES: Record<string, readonly string[]> = {
  "claude-color": ["claude", "anthropic"],
  "deepseek-color": ["deepseek", "深度求索"],
  "gemini-color": ["gemini", "gemma", "google", "谷歌"],
  kimi: ["kimi", "moonshot", "月之暗面"],
  "minimax-color": ["minimax"],
  "mistral-color": ["mistral"],
  mimocode: ["mimo", "xiaomi", "小米"],
  openai: ["openai", "chatgpt", "gpt-"],
  "qwen-color": ["qwen", "qwq", "通义", "千问"],
  "stepfun-color": ["stepfun", "step-"],
  xai: ["xai", "grok"],
  "zhipu-color": ["zhipu", "glm", "智谱", "bigmodel"],
  zai: ["z.ai"],
  "volcengine-color": [
    "volcengine",
    "volces",
    "火山",
    "方舟",
    "豆包",
    "doubao",
  ],
  "tencentcloud-color": ["tencent", "tokenhub", "腾讯"],
  "baiducloud-color": ["baidu", "qianfan", "百度", "千帆"],
  "bedrock-color": ["bedrock", "aws"],
  groq: ["groq"],
  longcat: ["longcat"],
  nousresearch: ["nous"],
  ollama: ["ollama"],
  "voyage-color": ["voyage"],
  openrouter: ["openrouter"],
  opencode: ["opencode"],
  vercel: ["vercel"],
  gmicloud: ["gmicloud"],
  "together-color": ["together"],
  "fireworks-color": ["fireworks"],
  "siliconcloud-color": ["silicon", "硅基"],
  "nvidia-color": ["nvidia"],
  "modelscope-color": ["modelscope", "魔搭"],
  "aihubmix-color": ["aihubmix"],
  "ai302-color": ["302"],
  "cherryin-color": ["cherryin", "cherry"],
  "cloudflare-color": ["cloudflare"],
  cline: ["cline"],
  kilo: ["kilo"],
  commandcode: ["commandcode"],
  "pipellm-color": ["pipellm"],
  yylx: ["yylx"],
};

/** The icon key for a provider name. It is undefined when no brand word matches. */
export function providerKeyFor(name: string): string | undefined {
  const lower = name.toLowerCase();
  return Object.keys(PROVIDER_ALIASES).find((key) =>
    PROVIDER_ALIASES[key]?.some((alias) => lower.includes(alias))
  );
}

/**
 * The icon key of a provider.
 *
 * A preset that matches the API URL comes first. The provider name is next,
 * then the protocol. A provider with no match gets the neutral `generic` key.
 */
export function providerIconKey(input: {
  name: string;
  baseURL: string;
  protocol?: ModelProtocol;
}): string {
  const preset = PROVIDER_PRESETS.find(
    (entry) => entry.baseURL === input.baseURL
  );
  if (preset) {
    return preset.icon;
  }
  const byName = providerKeyFor(input.name);
  if (byName) {
    return byName;
  }
  const byProtocol = input.protocol
    ? PROTOCOL_ICONS[input.protocol]
    : undefined;
  return byProtocol ?? "generic";
}
