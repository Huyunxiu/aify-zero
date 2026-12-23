import * as React from "react";

import { PrototypePicker } from "./picker";
import { DrillVariant, OptionTwoPrototype, SplitVariant } from "./variants";

const VARIANTS = [
  { Component: DrillVariant, id: "drill", label: "Drill" },
  { Component: SplitVariant, id: "split", label: "Split" },
  { Component: OptionTwoPrototype, id: "tabs", label: "Tabs" },
] as const;

const readVariantIndex = (): number => {
  const requested = Number.parseInt(
    new URLSearchParams(window.location.search).get("v") ?? "",
    10
  );

  return Number.isInteger(requested) &&
    requested >= 1 &&
    requested <= VARIANTS.length
    ? requested - 1
    : 0;
};

/**
 * Three ways to open one Automation and its runs. The picker is harness
 * chrome: it switches the direction and remembers the choice in `?v=`.
 */
export function AutomationDetailPrototypes() {
  const [index, setIndex] = React.useState(readVariantIndex);

  const select = React.useCallback((next: number): void => {
    const item = VARIANTS[next];

    if (item === undefined) {
      return;
    }

    setIndex(next);

    const url = new URL(window.location.href);

    url.searchParams.set("v", String(next + 1));
    window.history.replaceState(null, "", url);
  }, []);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const { target } = event;

      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        (target instanceof HTMLElement &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.tagName === "SELECT" ||
            target.isContentEditable))
      ) {
        return;
      }

      if (event.key === "ArrowRight") {
        event.preventDefault();
        select((index + 1) % VARIANTS.length);

        return;
      }

      if (event.key === "ArrowLeft") {
        event.preventDefault();
        select((index - 1 + VARIANTS.length) % VARIANTS.length);

        return;
      }

      const numeric = Number.parseInt(event.key, 10);

      if (numeric >= 1 && numeric <= VARIANTS.length) {
        event.preventDefault();
        select(numeric - 1);
      }
    };

    document.addEventListener("keydown", onKeyDown);

    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [index, select]);

  const active = VARIANTS[index] ?? VARIANTS[0];

  if (active === undefined) {
    return null;
  }

  const Active = active.Component;

  return (
    <div className="h-dvh w-full">
      <Active key={active.id} />
      <PrototypePicker activeIndex={index} items={VARIANTS} onSelect={select} />
    </div>
  );
}
