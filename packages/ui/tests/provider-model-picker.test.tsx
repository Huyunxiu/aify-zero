// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { ProviderModelPicker } from "../src/blocks/settings/provider-model-picker";
import type {
  ProviderModelList,
  ProviderModelRow,
} from "../src/blocks/settings/provider-model-picker";
import { i18n } from "../src/i18n";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const models: ProviderModelList["models"] = [
  { id: "fake-fast", name: "Fake Fast" },
];

let unmount: (() => void) | undefined;

function mountPicker(options?: {
  modelList?: ProviderModelList["models"];
  selected?: ProviderModelRow[];
}) {
  const onSelectedChange = vi.fn<(models: ProviderModelRow[]) => void>();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <ProviderModelPicker
        modelList={{
          error: "",
          fetch: () => {},
          models: options?.modelList ?? models,
          phase: "ready",
        }}
        onSelectedChange={onSelectedChange}
        selected={options?.selected ?? []}
      />
    );
  });

  unmount = () => {
    act(() => {
      root.unmount();
    });
    container.remove();
  };

  return { container, onSelectedChange };
}

function searchField(container: HTMLElement): HTMLInputElement {
  const field = container.querySelector<HTMLInputElement>(
    'input[aria-label="Search models or enter a model id"]'
  );
  if (field === null) {
    throw new Error("The model search field is not rendered");
  }
  return field;
}

function manualModelButton(
  container: HTMLElement
): HTMLButtonElement | undefined {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.includes("as a model id")
  );
}

function modelCheckboxes(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[role="checkbox"]')];
}

async function checkModel(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
}

async function typeSearch(
  container: HTMLElement,
  value: string
): Promise<HTMLInputElement> {
  const field = searchField(container);
  await act(async () => {
    Reflect.set(HTMLInputElement.prototype, "value", value, field);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  return field;
}

async function pressEnter(field: HTMLInputElement): Promise<void> {
  await act(async () => {
    field.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "Enter" })
    );
    await Promise.resolve();
  });
}

describe(ProviderModelPicker, () => {
  beforeAll(async () => {
    await i18n.changeLanguage("en-US");
  });

  afterEach(() => {
    unmount?.();
    unmount = undefined;
  });

  test("an existing model id in another case does not become a manual model", async () => {
    const { container, onSelectedChange } = mountPicker();
    const field = await typeSearch(container, "FAKE-FAST");

    expect(modelCheckboxes(container)).toHaveLength(1);
    expect(manualModelButton(container)).toBeUndefined();
    await pressEnter(field);
    expect(onSelectedChange).not.toHaveBeenCalled();
  });

  test("an existing model name does not become a manual model", async () => {
    const { container, onSelectedChange } = mountPicker();
    const field = await typeSearch(container, "fake fast");

    expect(modelCheckboxes(container)).toHaveLength(1);
    expect(manualModelButton(container)).toBeUndefined();
    await pressEnter(field);
    expect(onSelectedChange).not.toHaveBeenCalled();
  });

  test("a returned model keeps its declared capabilities and context", async () => {
    const { container, onSelectedChange } = mountPicker({
      modelList: [
        {
          context: 128_000,
          id: "capable",
          input: ["text", "image"],
          name: "Capable",
          output: ["text"],
          reasoning: true,
        },
        {
          id: "partial",
          input: ["text", "image"],
          name: "Partial",
        },
      ],
    });
    const checkboxes = modelCheckboxes(container);
    expect(checkboxes).toHaveLength(2);
    const [capable, partial] = checkboxes;
    if (capable === undefined || partial === undefined) {
      throw new Error("The picker did not render two model checkboxes");
    }

    await checkModel(capable);
    expect(onSelectedChange).toHaveBeenLastCalledWith([
      {
        active: true,
        id: "capable",
        limit: { context: 128_000 },
        modalities: { input: ["text", "image"], output: ["text"] },
        name: "Capable",
        reasoning: true,
      },
    ]);

    await checkModel(partial);
    expect(onSelectedChange).toHaveBeenLastCalledWith([
      { active: true, id: "partial", name: "Partial" },
    ]);
  });

  test("an unknown search value is offered as a manual model", async () => {
    const { container, onSelectedChange } = mountPicker();
    const field = await typeSearch(container, "new-model");

    expect(modelCheckboxes(container)).toHaveLength(0);
    expect(manualModelButton(container)).toBeDefined();
    await pressEnter(field);
    expect(onSelectedChange).toHaveBeenCalledWith([
      { active: true, id: "new-model", name: "new-model" },
    ]);
  });
});
