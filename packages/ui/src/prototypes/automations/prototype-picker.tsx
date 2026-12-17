import * as React from "react";

import "./prototype-picker.css";

export function PrototypePicker({
  active,
  names,
  onSelect,
}: {
  readonly active: number;
  readonly names: readonly string[];
  readonly onSelect: (index: number) => void;
}) {
  const navRef = React.useRef<HTMLElement>(null);
  const highlightRef = React.useRef<HTMLSpanElement>(null);
  const itemsRef = React.useRef<(HTMLButtonElement | null)[]>([]);
  const [ready, setReady] = React.useState(false);

  const moveHighlight = React.useCallback(() => {
    const item = itemsRef.current[active];
    const highlight = highlightRef.current;

    if (item === null || item === undefined || highlight === null) {
      return;
    }

    highlight.style.width = `${item.offsetWidth}px`;
    highlight.style.transform = `translateX(${item.offsetLeft}px)`;
  }, [active]);

  React.useLayoutEffect(() => {
    moveHighlight();
  }, [moveHighlight]);

  React.useEffect(() => {
    const move = (): void => {
      moveHighlight();
    };

    window.addEventListener("resize", move);

    const observer = new ResizeObserver(move);
    const nav = navRef.current;

    if (nav !== null) {
      observer.observe(nav);
    }

    return () => {
      observer.disconnect();
      window.removeEventListener("resize", move);
    };
  }, [moveHighlight]);

  React.useEffect(() => {
    const first = requestAnimationFrame(() => {
      const second = requestAnimationFrame(() => {
        setReady(true);
      });

      return second;
    });

    return () => {
      cancelAnimationFrame(first);
    };
  }, []);

  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;

      if (
        target !== null &&
        (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) ||
          target.isContentEditable)
      ) {
        return;
      }

      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }

      const selected = Number.parseInt(event.key, 10);

      if (selected >= 1 && selected <= names.length) {
        onSelect(selected - 1);
      } else if (event.key === "ArrowRight") {
        onSelect((active + 1) % names.length);
      } else if (event.key === "ArrowLeft") {
        onSelect((active - 1 + names.length) % names.length);
      }
    };

    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [active, names.length, onSelect]);

  return (
    <nav
      aria-label="Prototype variants"
      className="proto-picker"
      data-ready={ready ? "" : undefined}
      ref={navRef}
    >
      <span
        aria-hidden="true"
        className="proto-picker-highlight"
        ref={highlightRef}
      />
      {names.map((name, index) => (
        <button
          aria-current={index === active ? "true" : undefined}
          className="proto-picker-item"
          data-active={index === active ? "" : undefined}
          key={name}
          onClick={() => {
            onSelect(index);
          }}
          ref={(element) => {
            itemsRef.current[index] = element;
          }}
          type="button"
        >
          {name}
        </button>
      ))}
    </nav>
  );
}
