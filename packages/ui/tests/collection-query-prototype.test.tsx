// @vitest-environment happy-dom

import { createAgent } from "@ui-sdk/react/agent";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, test } from "vitest";

import "../src/i18n";
import { CollectionQueryPrototype } from "../src/prototypes/collection-query/prototypes";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

HTMLElement.prototype.showPopover = function showPopover() {};
HTMLElement.prototype.hidePopover = function hidePopover() {};
Element.prototype.getAnimations = () => [];
Element.prototype.scrollIntoView = function scrollIntoView() {};
Element.prototype.checkVisibility = () => true;
Element.prototype.getClientRects = () => [] as unknown as DOMRectList;
document.elementFromPoint = () => null;
document.elementsFromPoint = () => [];
document.head.append(
  Object.assign(document.createElement("style"), {
    textContent: "[popover] { display: block !important }",
  })
);

const agent = createAgent();

let unmount: (() => void) | undefined;

function mountPrototype(): HTMLElement {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  act(() => {
    root.render(<CollectionQueryPrototype />);
  });

  unmount = () => {
    act(() => {
      root.unmount();
    });
    container.remove();
  };

  return container;
}

function pageComponents() {
  return agent
    .snapshot()
    .filter(
      (entry) =>
        entry.offPage !== true &&
        entry.component !== "more" &&
        entry.component !== "closed"
    );
}

async function settleUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

function expectOk(result: Awaited<ReturnType<typeof agent.act>>): void {
  expect(result).toMatchObject({ ok: true });
}

describe(CollectionQueryPrototype, () => {
  beforeAll(() => {
    if (!("ResizeObserver" in globalThis)) {
      Object.defineProperty(globalThis, "ResizeObserver", {
        configurable: true,
        value: class ResizeObserver {
          disconnect = (): undefined => undefined;
          observe = (): undefined => undefined;
          unobserve = (): undefined => undefined;
        },
      });
    }
  });

  afterEach(() => {
    unmount?.();
    unmount = undefined;
  });

  test("names every control for assistive technology and agents", () => {
    mountPrototype();
    const components = pageComponents();

    for (const entry of components) {
      expect(
        entry.label,
        `${entry.component} ${entry.ref} has no name`
      ).toBeTruthy();
    }

    const labels = components.map((entry) => entry.label);
    expect(labels).toStrictEqual(
      expect.arrayContaining(["Filter", "Sort: Default", "Prototype version"])
    );

    const variants = components.find(
      (entry) => entry.component === "segmented-control"
    );
    expect(variants?.items).toStrictEqual([
      { label: "Toolbar popover", value: "toolbar" },
      { label: "Inline bar", value: "inline" },
    ]);
  });

  test("keeps the operator path behind Advanced filter", async () => {
    const container = mountPrototype();
    await agent.act({ steps: [{ action: "press", ref: "Filter" }] });

    const advanced = await agent.act({
      steps: [{ action: "press", ref: "Advanced filter" }],
    });
    expectOk(advanced);

    const selectedField = await agent.act({
      steps: [{ action: "run", args: ["status"], ref: "Search fields" }],
    });
    expectOk(selectedField);

    const selectedOperator = await agent.act({
      steps: [{ action: "run", args: ["isAnyOf"], ref: "Search operators" }],
    });
    expectOk(selectedOperator);

    const selectedValue = await agent.act({
      steps: [{ action: "run", args: ["done"], ref: "Search values" }],
    });
    expectOk(selectedValue);

    const added = await agent.act({
      steps: [{ action: "press", ref: "Add condition" }],
    });
    expectOk(added);
    await settleUi();

    expect(container.querySelector("output")?.textContent).toBe(
      "3 of 14 items"
    );
    expect(
      pageComponents().some((entry) => entry.label === "Search fields")
    ).toBeTruthy();
    expect(
      pageComponents().some(
        (entry) => entry.label === "Remove filter: Status is any of Done"
      )
    ).toBeTruthy();
  });

  test("sorts from the panel and changes direction in place", async () => {
    const container = mountPrototype();
    const opened = await agent.act({
      steps: [{ action: "press", ref: "Sort: Default" }],
    });
    expectOk(opened);

    const sorted = await agent.act({
      steps: [{ action: "setValue", args: ["Title"], ref: "Sort by" }],
    });
    expectOk(sorted);
    await settleUi();

    expect(
      pageComponents().some((entry) => entry.label === "Sort: Title")
    ).toBeTruthy();
    expect(
      container.querySelector('th[aria-sort="ascending"]')?.textContent?.trim()
    ).toBe("Title");
    expect(container.querySelector("tbody tr")?.textContent?.trim()).toContain(
      "Add empty states for filters"
    );

    const descending = await agent.act({
      steps: [{ action: "setValue", args: ["Descending"], ref: "Order" }],
    });
    expectOk(descending);
    await settleUi();

    expect(
      container.querySelector('th[aria-sort="descending"]')?.textContent?.trim()
    ).toBe("Title");
    expect(container.querySelector("tbody tr")?.textContent?.trim()).toContain(
      "Write onboarding guide"
    );
  });

  test("adds a filter from the value menu and keeps the menu open", async () => {
    const container = mountPrototype();
    const opened = await agent.act({
      steps: [{ action: "press", ref: "Filter" }],
    });
    expectOk(opened);

    const selectedField = await agent.act({
      steps: [{ action: "run", args: ["status"], ref: "Search fields" }],
    });
    expectOk(selectedField);

    const added = await agent.act({
      steps: [{ action: "run", args: ["done"], ref: "Search values" }],
    });
    expectOk(added);
    await settleUi();

    expect(container.querySelector("output")?.textContent).toBe(
      "3 of 14 items"
    );
    const labels = pageComponents().map((entry) => entry.label);
    expect(labels).toStrictEqual(
      expect.arrayContaining([
        "Search fields",
        "Edit filter: Status is any of Done",
        "Remove filter: Status is any of Done",
      ])
    );
  });
});
