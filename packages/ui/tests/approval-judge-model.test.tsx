import type { ModelRef } from "@workspace/shared/model";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import { ApprovalJudgeModelSelect } from "../src/blocks/settings/general-settings";
import "../src/i18n";
import { modelOption } from "./support/session-composer-fixtures";

const storedModel = modelOption({
  name: "GPT-5",
  providerId: "openai",
  providerName: "OpenAI",
  providerIcon: "openai",
  ref: { modelId: "gpt-5", providerId: "openai" },
});

const noModelChange = vi.fn<(model: ModelRef | null) => void>();

describe(ApprovalJudgeModelSelect, () => {
  test("shows the stored model as the selected value and offers Follow session model", () => {
    const storedHtml = renderToStaticMarkup(
      <ApprovalJudgeModelSelect
        disabled={false}
        models={[storedModel]}
        onModelChange={noModelChange}
        value={storedModel.ref}
      />
    );
    const followingHtml = renderToStaticMarkup(
      <ApprovalJudgeModelSelect
        disabled={false}
        models={[storedModel]}
        onModelChange={noModelChange}
        value={null}
      />
    );

    const followingTriggerHtml = followingHtml.split("</button>")[0] ?? "";
    expect(storedHtml).toContain(">OpenAI · GPT-5<");
    expect(followingTriggerHtml).toContain(">Follow session model<");
    expect(followingTriggerHtml).not.toContain("__follow_session__");
  });
});
