import {
  MODEL_PROTOCOLS,
  PROTOCOL_ICONS,
  PROVIDER_PRESETS,
  providerPresetBaseURL,
} from "@workspace/shared/model";
import { describe, expect, test } from "vitest";

import { hasIcon } from "../src/blocks/brand-icon";
import { providerIconKey } from "../src/lib/provider-icon";

describe("provider icon", () => {
  test("every protocol gives an existing icon", () => {
    const missing = MODEL_PROTOCOLS.filter(
      (protocol) => !hasIcon(PROTOCOL_ICONS[protocol])
    );
    expect(missing).toStrictEqual([]);
  });

  test("a matched preset icon comes first", () => {
    const [preset] = PROVIDER_PRESETS;
    if (preset === undefined) {
      throw new Error("a preset is required");
    }
    expect(
      providerIconKey({
        name: "DeepSeek",
        baseURL: providerPresetBaseURL(preset),
        protocol: "responses",
      })
    ).toBe(preset.icon);
  });

  test("a provider name comes before its protocol", () => {
    expect(
      providerIconKey({
        name: "DeepSeek",
        baseURL: "https://api.example.com/v1",
        protocol: "responses",
      })
    ).toBe("deepseek-color");
  });

  test("a protocol-specific preset URL still gives the preset icon", () => {
    const deepseek = PROVIDER_PRESETS.find(
      (preset) => preset.id === "deepseek"
    );
    if (deepseek === undefined) {
      throw new Error("the DeepSeek preset is required");
    }

    expect(
      providerIconKey({
        name: "My relay",
        baseURL: providerPresetBaseURL(deepseek, "messages"),
        protocol: "messages",
      })
    ).toBe(deepseek.icon);
  });

  test("the protocol is the fallback for an unknown name", () => {
    expect(
      providerIconKey({
        name: "My relay",
        baseURL: "https://api.example.com/v1",
        protocol: "chat-completions",
      })
    ).toBe("openai");
    expect(
      providerIconKey({
        name: "My relay",
        baseURL: "https://api.example.com/v1",
        protocol: "responses",
      })
    ).toBe("openai");
    expect(
      providerIconKey({
        name: "My relay",
        baseURL: "https://api.example.com/v1",
        protocol: "messages",
      })
    ).toBe("claude-color");
    expect(
      providerIconKey({
        name: "My relay",
        baseURL: "https://api.example.com/v1",
        protocol: "interactions",
      })
    ).toBe("gemini-color");
  });

  test("a provider with no match uses the neutral icon", () => {
    expect(
      providerIconKey({
        name: "My relay",
        baseURL: "https://api.example.com/v1",
      })
    ).toBe("generic");
  });
});
