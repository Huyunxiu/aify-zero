import { describe, expect, test } from "vitest";

import { flattenModels } from "../src/lib/models";

describe(flattenModels, () => {
  test("an omitted capability is not reported as supported", () => {
    const options = flattenModels([
      {
        active: true,
        baseURL: "",
        id: "provider",
        models: [{ active: true, id: "model", name: "Model" }],
        name: "Provider",
        protocol: "openai-chat",
      },
    ]);

    expect(options).toStrictEqual([
      {
        acceptsImage: false,
        name: "Model",
        providerBaseURL: "",
        providerId: "provider",
        providerName: "Provider",
        providerProtocol: "openai-chat",
        reasoning: false,
        ref: { modelId: "model", providerId: "provider" },
      },
    ]);
  });

  test("a declared capability is reported as supported", () => {
    const options = flattenModels([
      {
        active: true,
        baseURL: "https://api.example.com/v1",
        id: "provider",
        models: [
          {
            active: true,
            id: "model",
            name: "Model",
            modalities: { input: ["text", "image"], output: ["text"] },
            reasoning: true,
          },
        ],
        name: "Provider",
        protocol: "openai-responses",
      },
    ]);

    expect(options).toStrictEqual([
      {
        acceptsImage: true,
        name: "Model",
        providerBaseURL: "https://api.example.com/v1",
        providerId: "provider",
        providerName: "Provider",
        providerProtocol: "openai-responses",
        reasoning: true,
        ref: { modelId: "model", providerId: "provider" },
      },
    ]);
  });
});
