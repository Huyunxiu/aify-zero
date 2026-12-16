import { describe, expect, test } from "vitest";

import { flattenModels } from "../src/lib/models";

describe(flattenModels, () => {
  test("an omitted capability is not reported as supported", () => {
    const options = flattenModels([
      {
        active: true,
        id: "provider",
        models: [{ active: true, id: "model", name: "Model" }],
        name: "Provider",
      },
    ]);

    expect(options).toStrictEqual([
      {
        acceptsImage: false,
        name: "Model",
        providerId: "provider",
        providerName: "Provider",
        reasoning: false,
        ref: { modelId: "model", providerId: "provider" },
      },
    ]);
  });

  test("a declared capability is reported as supported", () => {
    const options = flattenModels([
      {
        active: true,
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
      },
    ]);

    expect(options).toStrictEqual([
      {
        acceptsImage: true,
        name: "Model",
        providerId: "provider",
        providerName: "Provider",
        reasoning: true,
        ref: { modelId: "model", providerId: "provider" },
      },
    ]);
  });
});
