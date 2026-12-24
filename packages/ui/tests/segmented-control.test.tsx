// @vitest-environment happy-dom

import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import {
  SegmentedControl,
  SegmentedControlItem,
} from "../src/components/segmented-control";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let unmount: (() => void) | undefined;

function ControlledControl({
  onValueChange,
}: {
  readonly onValueChange: (value: string | null) => void;
}) {
  const [value, setValue] = useState("overview");

  return (
    <SegmentedControl
      aria-label="View"
      onValueChange={(next) => {
        onValueChange(next);
        if (next !== null) {
          setValue(next);
        }
      }}
      value={value}
    >
      <SegmentedControlItem value="overview">Overview</SegmentedControlItem>
      <SegmentedControlItem disabled value="settings">
        Settings
      </SegmentedControlItem>
      <SegmentedControlItem value="runs">Run history</SegmentedControlItem>
    </SegmentedControl>
  );
}

function mountControl() {
  const onValueChange = vi.fn<(value: string | null) => void>();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  act(() => {
    root.render(<ControlledControl onValueChange={onValueChange} />);
  });

  unmount = () => {
    act(() => {
      root.unmount();
    });
    container.remove();
  };

  return { container, onValueChange };
}

function radio(container: HTMLElement, name: string): HTMLButtonElement {
  const item = [
    ...container.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
  ].find((candidate) => candidate.textContent === name);
  if (item === undefined) {
    throw new Error(`The ${name} item is not rendered`);
  }
  return item;
}

describe(SegmentedControl, () => {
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

  test("renders radio items with the existing size classes", () => {
    const html = renderToStaticMarkup(
      <SegmentedControl aria-label="View" size="sm" value="runs">
        <SegmentedControlItem value="overview">Overview</SegmentedControlItem>
        <SegmentedControlItem value="runs">Run history</SegmentedControlItem>
      </SegmentedControl>
    );

    expect(html).toContain('role="radiogroup"');
    expect(html).toContain("h-6 px-[calc(--spacing(2)-1px)]");
    expect(html).toContain('type="button"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain(">Run history</button>");
  });

  test("checks the next item on click", async () => {
    const { container, onValueChange } = mountControl();
    const runs = radio(container, "Run history");

    await act(async () => {
      runs.click();
      await Promise.resolve();
    });

    expect(onValueChange).toHaveBeenCalledWith("runs");
    expect(runs.getAttribute("aria-checked")).toBe("true");
    expect(radio(container, "Overview").getAttribute("aria-checked")).toBe(
      "false"
    );
  });

  test("moves to the next item with the arrow keys", async () => {
    const { container, onValueChange } = mountControl();
    const overview = radio(container, "Overview");

    await act(async () => {
      overview.focus();
      overview.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" })
      );
      await Promise.resolve();
    });

    expect(onValueChange).toHaveBeenCalledWith("runs");
    expect(radio(container, "Run history").getAttribute("aria-checked")).toBe(
      "true"
    );
  });

  test("ignores a disabled item", async () => {
    const { container, onValueChange } = mountControl();

    await act(async () => {
      radio(container, "Settings").click();
      await Promise.resolve();
    });

    expect(onValueChange).not.toHaveBeenCalled();
    expect(radio(container, "Overview").getAttribute("aria-checked")).toBe(
      "true"
    );
  });
});
