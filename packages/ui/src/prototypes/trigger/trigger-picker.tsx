import * as React from "react";

export function TriggerPicker({
  active,
  names,
  onReplay,
  onSelect,
}: {
  readonly active: number;
  readonly names: readonly string[];
  readonly onReplay: () => void;
  readonly onSelect: (index: number) => void;
}) {
  const itemRefs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const [ready, setReady] = React.useState(false);
  const [highlight, setHighlight] = React.useState({ left: 0, width: 0 });

  const measure = React.useCallback(() => {
    const item = itemRefs.current[active];

    if (item === null || item === undefined) {
      return;
    }

    setHighlight({ left: item.offsetLeft, width: item.offsetWidth });
  }, [active]);

  React.useLayoutEffect(() => {
    measure();
  }, [measure, ready]);

  React.useEffect(() => {
    window.addEventListener("resize", measure);

    return () => {
      window.removeEventListener("resize", measure);
    };
  }, [measure]);

  React.useEffect(() => {
    let first = 0;
    let second = 0;

    first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        setReady(true);
      });
    });

    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, []);

  return (
    <nav
      aria-label="Prototype variants"
      className="proto-picker"
      data-ready={ready ? "" : undefined}
    >
      <span
        aria-hidden="true"
        className="proto-picker-highlight"
        style={{
          transform: `translateX(${highlight.left}px)`,
          width: highlight.width,
        }}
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
            itemRefs.current[index] = element;
          }}
          type="button"
        >
          {name}
        </button>
      ))}
      <span aria-hidden="true" className="proto-picker-divider" />
      <button
        aria-label="Replay animation (R)"
        className="proto-picker-item proto-picker-replay"
        onClick={onReplay}
        type="button"
      >
        ↻
      </button>
    </nav>
  );
}
