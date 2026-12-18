import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { AppPreview } from "./app-preview";
import { IconEnvironmentProvider } from "./icon-style";
import type { IconStyle } from "./icon-style";

import "./kubai-icons-prototype.css";

const VARIANTS: readonly { readonly id: IconStyle; readonly label: string }[] =
  [
    { id: "line", label: "Line" },
    { id: "line-duo", label: "Line two-tone" },
    { id: "solid", label: "Solid" },
    { id: "solid-tint", label: "Solid tint" },
    { id: "current", label: "Lucide" },
  ];

const STORAGE_KEY = "kubai-icons-prototype-style";

/** The variant that the URL names, or the one that this session last chose. */
function initialStyle(): IconStyle {
  if (typeof window === "undefined") {
    return "line";
  }

  const requested = Number.parseInt(
    new URLSearchParams(window.location.search).get("v") ?? "",
    10
  );
  const index = Number.isInteger(requested) ? requested - 1 : -1;
  const fromUrl = VARIANTS[index]?.id;

  if (fromUrl !== undefined) {
    return fromUrl;
  }

  const stored = window.sessionStorage.getItem(STORAGE_KEY);
  const fromSession = VARIANTS.find((variant) => variant.id === stored)?.id;

  return fromSession ?? "line";
}

export function KubaiIconsPrototype() {
  const [style, setStyle] = useState<IconStyle>(initialStyle);
  const [playAll, setPlayAll] = useState(false);
  const [ready, setReady] = useState(false);
  const highlightRef = useRef<HTMLSpanElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const replayTimerRef = useRef<number | null>(null);

  const moveHighlight = useCallback(() => {
    const index = VARIANTS.findIndex((variant) => variant.id === style);
    const item = itemRefs.current[index];
    const highlight = highlightRef.current;

    if (item === null || item === undefined || highlight === null) {
      return;
    }

    highlight.style.width = `${String(item.offsetWidth)}px`;
    highlight.style.transform = `translateX(${String(item.offsetLeft)}px)`;
  }, [style]);

  useLayoutEffect(() => {
    moveHighlight();
  }, [moveHighlight]);

  useEffect(() => {
    const handleResize = () => {
      moveHighlight();
    };

    window.addEventListener("resize", handleResize);

    return () => {
      window.removeEventListener("resize", handleResize);
    };
  }, [moveHighlight]);

  useEffect(() => {
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => {
        setReady(true);
      });
    });

    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, []);

  const select = useCallback((next: IconStyle) => {
    const index = VARIANTS.findIndex((variant) => variant.id === next);
    const url = new URL(window.location.href);

    setStyle(next);
    url.searchParams.set("v", String(index + 1));
    window.history.replaceState(null, "", url);
    window.sessionStorage.setItem(STORAGE_KEY, next);
  }, []);

  const replay = useCallback(() => {
    if (replayTimerRef.current !== null) {
      window.clearTimeout(replayTimerRef.current);
    }

    setPlayAll(false);
    requestAnimationFrame(() => {
      setPlayAll(true);
      replayTimerRef.current = window.setTimeout(() => {
        replayTimerRef.current = null;
        setPlayAll(false);
      }, 800);
    });
  }, []);

  useEffect(
    () => () => {
      if (replayTimerRef.current !== null) {
        window.clearTimeout(replayTimerRef.current);
      }
    },
    []
  );

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      const { target } = event;

      if (
        target instanceof HTMLElement &&
        (/^(INPUT|TEXTAREA|SELECT)$/u.test(target.tagName) ||
          target.isContentEditable)
      ) {
        return;
      }

      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }

      const number = Number.parseInt(event.key, 10);

      if (number >= 1 && number <= VARIANTS.length) {
        const selected = VARIANTS[number - 1];

        if (selected !== undefined) {
          select(selected.id);
        }

        return;
      }

      const index = VARIANTS.findIndex((variant) => variant.id === style);

      if (event.key === "ArrowRight") {
        const next = VARIANTS[(index + 1) % VARIANTS.length];

        if (next !== undefined) {
          select(next.id);
        }
      } else if (event.key === "ArrowLeft") {
        const previous =
          VARIANTS[(index - 1 + VARIANTS.length) % VARIANTS.length];

        if (previous !== undefined) {
          select(previous.id);
        }
      } else if (event.key === "r" || event.key === "R") {
        replay();
      }
    };

    window.addEventListener("keydown", handleKey);

    return () => {
      window.removeEventListener("keydown", handleKey);
    };
  }, [replay, select, style]);

  return (
    <IconEnvironmentProvider playAll={playAll} style={style}>
      <AppPreview />

      <nav
        aria-label="Prototype variants"
        className="proto-picker"
        data-position="top"
        data-ready={ready ? "" : undefined}
      >
        <span
          aria-hidden="true"
          className="proto-picker-highlight"
          ref={highlightRef}
        />
        {VARIANTS.map((variant, index) => (
          <button
            aria-current={style === variant.id ? "true" : undefined}
            className="proto-picker-item"
            data-active={style === variant.id ? "" : undefined}
            key={variant.id}
            onClick={() => {
              select(variant.id);
            }}
            ref={(node) => {
              itemRefs.current[index] = node;
            }}
            type="button"
          >
            {variant.label}
          </button>
        ))}
        <span aria-hidden="true" className="proto-picker-divider" />
        <button
          aria-label="Replay animation (R)"
          className="proto-picker-item proto-picker-replay"
          onClick={replay}
          type="button"
        >
          ↻
        </button>
      </nav>
    </IconEnvironmentProvider>
  );
}
