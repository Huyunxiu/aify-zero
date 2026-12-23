import {
  MODEL_PROTOCOLS,
  PROTOCOL_ICONS,
  PROVIDER_PRESETS,
} from "@workspace/shared/model";
import { describe, expect, test } from "vitest";

import { hasIcon } from "../src/blocks/brand-icon";
import { presetIconFor, providerIconKey } from "../src/blocks/provider-logo";

describe("provider icon", () => {
  test("every protocol gives an existing icon", () => {
    const missing = MODEL_PROTOCOLS.filter(
      (protocol) => !hasIcon(PROTOCOL_ICONS[protocol])
    );
    expect(missing).toStrictEqual([]);
  });

  test("the protocol map covers every protocol", () => {
    expect(Object.keys(PROTOCOL_ICONS).toSorted()).toStrictEqual(
      [...MODEL_PROTOCOLS].toSorted()
    );
  });

  test("a matched preset icon comes first", () => {
    expect(
      providerIconKey({
        name: "DeepSeek",
        icon: "openrouter",
        protocol: "openai-responses",
      })
    ).toBe("openrouter");
  });

  test("a provider name comes before its protocol", () => {
    expect(
      providerIconKey({
        name: "DeepSeek",
        icon: presetIconFor("https://api.example.com"),
        protocol: "openai-responses",
      })
    ).toBe("deepseek-color");
  });

  test("the protocol is the fallback for an unknown name", () => {
    expect(providerIconKey({ name: "My relay", protocol: "openai-chat" })).toBe(
      "openai"
    );
    expect(
      providerIconKey({ name: "My relay", protocol: "openai-responses" })
    ).toBe("openai");
  });

  test("a provider with no match uses the neutral icon", () => {
    expect(providerIconKey({ name: "My relay" })).toBe("generic");
  });

  test("a preset matches by its exact API URL", () => {
    const [preset] = PROVIDER_PRESETS;
    if (preset === undefined) {
      throw new Error("a preset is required");
    }
    expect(presetIconFor(preset.baseURL)).toBe(preset.icon);
    expect(presetIconFor("https://api.example.com")).toBeUndefined();
  });
});
