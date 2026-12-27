import * as React from "react";

import "./sort-filter-picker.css";

const VARIANT_PARAM = "v";

const readVariant = (count: number): number => {
  if (typeof window === "undefined") {
    return 0;
  }

  const raw = new URL(window.location.href).searchParams.get(VARIANT_PARAM);
  const index = raw === null ? 0 : Number.parseInt(raw, 10) - 1;

  return Number.isInteger(index) && index >= 0 && index < count ? index : 0;
};

const writeVariant = (index: number): void => {
  const url = new URL(window.location.href);

  url.searchParams.set(VARIANT_PARAM, String(index + 1));

  if (url.href !== window.location.href) {
    window.history.replaceState(window.history.state, "", url);
  }
};

export function usePrototypeVariant(count: number): {
  readonly active: number;
  readonly setActive: (index: number) => void;
} {
  const [active, setActiveState] = React.useState(() => readVariant(count));

  React.useEffect(() => {
    writeVariant(active);
  }, [active]);

  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return;
      }

      if (
        event.target instanceof HTMLElement &&
        (event.target.isContentEditable ||
          /^(INPUT|TEXTAREA|SELECT)$/u.test(event.target.tagName))
      ) {
        return;
      }

      const requested = Number.parseInt(event.key, 10);

      if (requested >= 1 && requested <= count) {
        event.preventDefault();
        setActiveState(requested - 1);
        return;
      }

      if (event.key === "ArrowRight") {
        event.preventDefault();
        setActiveState((previous) => (previous + 1) % count);
        return;
      }

      if (event.key === "ArrowLeft") {
        event.preventDefault();
        setActiveState((previous) => (previous - 1 + count) % count);
      }
    };
    const handlePopState = (): void => {
      setActiveState(readVariant(count));
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("popstate", handlePopState);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("popstate", handlePopState);
    };
  }, [count]);

  const setActive = React.useCallback(
    (index: number) => {
      if (index >= 0 && index < count) {
        setActiveState(index);
      }
    },
    [count]
  );

  return { active, setActive };
}

export function PrototypePicker({
  active,
  labels,
  onSelect,
}: {
  readonly active: number;
  readonly labels: readonly string[];
  readonly onSelect: (index: number) => void;
}) {
  const containerRef = React.useRef<HTMLElement>(null);
  const highlightRef = React.useRef<HTMLSpanElement>(null);
  const itemRefs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const [ready, setReady] = React.useState(false);

  const moveHighlight = React.useCallback(() => {
    const item = itemRefs.current[active];
    const highlight = highlightRef.current;

    if (item === undefined || item === null || highlight === null) {
      return;
    }

    highlight.style.width = `${item.offsetWidth}px`;
    highlight.style.transform = `translateX(${item.offsetLeft}px)`;
  }, [active]);

  React.useLayoutEffect(() => {
    moveHighlight();
  }, [moveHighlight]);

  React.useEffect(() => {
    let innerFrame = 0;
    let outerFrame = 0;

    outerFrame = requestAnimationFrame(() => {
      innerFrame = requestAnimationFrame(() => {
        setReady(true);
      });
    });

    const observer = new ResizeObserver(() => {
      moveHighlight();
    });
    const handleResize = (): void => {
      moveHighlight();
    };

    if (containerRef.current !== null) {
      observer.observe(containerRef.current);
    }

    window.addEventListener("resize", handleResize);
    void document.fonts.ready.then(moveHighlight);

    return () => {
      cancelAnimationFrame(outerFrame);
      cancelAnimationFrame(innerFrame);
      observer.disconnect();
      window.removeEventListener("resize", handleResize);
    };
  }, [moveHighlight]);

  return (
    <nav
      aria-label="Prototype variants"
      className="proto-picker"
      data-ready={ready ? "" : undefined}
      ref={containerRef}
    >
      <span
        aria-hidden="true"
        className="proto-picker-highlight"
        ref={highlightRef}
      />
      {labels.map((label, index) => {
        const selected = active === index;

        return (
          <button
            aria-current={selected ? "true" : undefined}
            className="proto-picker-item"
            data-active={selected ? "" : undefined}
            key={label}
            onClick={() => {
              onSelect(index);
            }}
            ref={(element) => {
              itemRefs.current[index] = element;
            }}
            type="button"
          >
            {label}
          </button>
        );
      })}
    </nav>
  );
}
