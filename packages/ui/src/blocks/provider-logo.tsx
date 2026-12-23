import { PROVIDER_PRESETS, PROTOCOL_ICONS } from "@workspace/shared/model";
import type { ModelProtocol } from "@workspace/shared/model";

import { BrandIcon, hasIcon } from "./brand-icon";

/** 名字里的品牌词 → 图标键。顺序即优先级。 */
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

/** 按名字找供应商的图标键；找不到返回 undefined。 */
export function providerKeyFor(name: string): string | undefined {
  const lower = name.toLowerCase();
  return Object.keys(PROVIDER_ALIASES).find((key) =>
    PROVIDER_ALIASES[key]?.some((alias) => lower.includes(alias))
  );
}

/** The icon key of the preset whose API URL is this address. */
export function presetIconFor(baseURL: string): string | undefined {
  return PROVIDER_PRESETS.find((entry) => entry.baseURL === baseURL)?.icon;
}

/**
 * The icon key of a provider.
 *
 * A matched preset icon comes first. The provider name is next, then the
 * protocol. A provider with no match gets the neutral image.
 */
export function providerIconKey(input: {
  name: string;
  icon?: string;
  protocol?: ModelProtocol;
}): string {
  if (input.icon && hasIcon(input.icon)) {
    return input.icon;
  }
  const byName = providerKeyFor(input.name);
  if (byName && hasIcon(byName)) {
    return byName;
  }
  const byProtocol = input.protocol
    ? PROTOCOL_ICONS[input.protocol]
    : undefined;
  if (byProtocol && hasIcon(byProtocol)) {
    return byProtocol;
  }
  return "generic";
}

interface ProviderLogoProps {
  name: string;
  /** The icon key of a matched preset. It takes priority over the name. */
  icon?: string;
  /** The protocol gives the last brand image. */
  protocol?: ModelProtocol;
  className?: string;
}

/** The image of a provider. A provider with no match gets the neutral image. */
export function ProviderLogo({
  name,
  icon,
  protocol,
  className,
}: ProviderLogoProps) {
  return (
    <BrandIcon
      className={className}
      name={providerIconKey({ name, icon, protocol })}
    />
  );
}
