import type { ModelEffort } from "@workspace/shared/constants";
import type { ModelRef } from "@workspace/shared/model";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import { ModelSelect } from "../src/blocks/model-select";
import "../src/i18n";
import type { ModelOption } from "../src/lib/models";

const customModel: ModelOption = {
  acceptsImage: false,
  name: "my-finetune-v1",
  providerBaseURL: "https://api.example.com/v1",
  providerId: "custom",
  providerName: "My relay",
  providerProtocol: "openai-chat",
  reasoning: false,
  ref: { modelId: "my-finetune-v1", providerId: "custom" },
};

const noModelChange = vi.fn<(model: ModelRef) => void>();
const noEffortChange = vi.fn<(effort: ModelEffort) => void>();

describe(ModelSelect, () => {
  test("an unknown model under a custom provider uses the protocol icon", () => {
    const html = renderToStaticMarkup(
      <ModelSelect
        model={customModel.ref}
        modelEffort={undefined}
        models={[customModel]}
        onModelChange={noModelChange}
        onModelEffortChange={noEffortChange}
      />
    );

    expect(html).toContain("OpenAI");
    expect(html).not.toContain("M8 2.2");
  });
});
