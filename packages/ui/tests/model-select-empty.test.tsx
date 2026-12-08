// @vitest-environment happy-dom
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";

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

// React reads this flag before it lets `act` flush updates.
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | undefined;
let root: Root | undefined;

/** Mounts one node in the document and flushes its effects. */
const mount = (node: ReactNode): HTMLDivElement => {
  const element = document.createElement("div");
  document.body.append(element);
  container = element;
  root = createRoot(element);
  act(() => {
    root?.render(node);
  });
  return element;
};

describe("模型选择器的空状态", () => {
  afterEach(() => {
    if (root !== undefined) {
      act(() => {
        root?.unmount();
      });
    }
    container?.remove();
    container = undefined;
    root = undefined;
  });

  test("没有模型时画出空字盘", () => {
    const html = render([], "");

    expect(html).toContain('data-hairline="type-case"');
    expect(html).toContain('role="img"');
    expect(html).toContain(i18n.t("settings.provider.noModels"));
  });

  test("空字盘的无障碍名称来自翻译", () => {
    const element = mount(<ModelSelectEmpty models={[]} query="" />);
    const figure = element.querySelector('[role="img"]');

    expect(figure?.getAttribute("aria-label")).toBe(
      i18n.t("modelSelect.typeCaseMeans")
    );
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

  test("点击添加供应商按钮调用动作一次", () => {
    const onAddProvider = vi.fn<() => void>();
    const element = mount(
      <ModelSelectEmpty models={[]} onAddProvider={onAddProvider} query="" />
    );
    const button = element.querySelector("button");

    expect(button?.textContent).toBe(i18n.t("settings.provider.addProvider"));
    act(() => {
      button?.click();
    });
    expect(onAddProvider).toHaveBeenCalledOnce();
  });

  test("没有动作时按钮不出现，文字仍在", () => {
    const element = mount(<ModelSelectEmpty models={[]} query="" />);

    expect(element.querySelector("button")).toBeNull();
    expect(element.textContent).toContain(i18n.t("settings.provider.noModels"));
  });

  test("查询无结果时有动作也不画按钮", () => {
    const html = renderWithAction([option], "nothing-matches");

    expect(html).not.toContain("<button");
    expect(html).toContain(i18n.t("settings.provider.noMatches"));
  });
});
