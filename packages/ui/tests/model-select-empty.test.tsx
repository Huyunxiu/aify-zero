import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { ModelSelectEmpty } from "../src/blocks/model-select";
import { i18n } from "../src/i18n";
import type { ModelOption } from "../src/lib/models";

const option: ModelOption = {
  acceptsImage: false,
  name: "Test Model",
  providerId: "provider-1",
  providerName: "Provider One",
  reasoning: false,
  ref: { modelId: "model-1", providerId: "provider-1" },
};

const render = (models: ModelOption[], query: string) =>
  renderToStaticMarkup(<ModelSelectEmpty models={models} query={query} />);

const renderWithAction = (models: ModelOption[], query: string) =>
  renderToStaticMarkup(
    <ModelSelectEmpty models={models} onAddProvider={() => {}} query={query} />
  );

describe("模型选择器的空状态", () => {
  test("没有模型时画出空字盘", () => {
    const html = render([], "");

    expect(html).toContain('data-hairline="type-case"');
    expect(html).toContain('role="img"');
    expect(html).toContain(i18n.t("settings.provider.noModels"));
  });

  test("有模型但查询无结果时只有一行文字", () => {
    const html = render([option], "nothing-matches");

    expect(html).not.toContain("data-hairline");
    expect(html).toContain(i18n.t("settings.provider.noMatches"));
  });

  test("有动作时空列表用按钮代替那一行文字", () => {
    const html = renderWithAction([], "");

    expect(html).toContain('data-hairline="type-case"');
    expect(html).toContain("<button");
    expect(html).toContain(i18n.t("settings.provider.addProvider"));
    expect(html).not.toContain(i18n.t("settings.provider.noModels"));
  });

  test("查询无结果时有动作也不画按钮", () => {
    const html = renderWithAction([option], "nothing-matches");

    expect(html).not.toContain("<button");
    expect(html).toContain(i18n.t("settings.provider.noMatches"));
  });
});
