// @vitest-environment happy-dom

import { LOCAL_STORAGE_KEYS } from "@workspace/shared/constants";
import type * as LineIcons from "kubai-icons-react/line";
import type { ComponentProps, ComponentType } from "react";
import { act, createElement, forwardRef } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ThemeProvider, useTheme } from "../src/blocks/theme-provider";
import * as icons from "../src/icons";
import { BotIcon, SearchIcon } from "../src/icons";
import { ICON_STYLES } from "../src/theme";
import { installStorage, memoryStorage } from "./support/memory-storage";

vi.mock(import("kubai-icons-react/line"), async (importOriginal) => {
  const actual = await importOriginal();
  const MockBot = forwardRef<
    SVGSVGElement,
    {
      readonly strokeWidth?: number;
      readonly trigger?: string;
      readonly variant?: string;
    } & Record<string, unknown>
  >(function MockBot({ strokeWidth, trigger, variant, ...props }, ref) {
    return (
      <svg
        {...props}
        className="kubai-icon"
        data-stroke-width={strokeWidth}
        data-trigger={trigger}
        data-variant={variant}
        ref={ref}
      />
    );
  });

  return { ...actual, Bot: MockBot } as unknown as typeof LineIcons;
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const EXPECTED_VARIANT = {
  line: "outline",
  "line-duo": "line-duo",
  solid: "fill",
  "solid-tint": "solid-tint",
} as const;

const originalLocalStorage = (globalThis as { localStorage?: unknown })
  .localStorage;

function IconStyleHarness() {
  const theme = useTheme();
  const { iconStyle, setIconStyle } = theme;

  return (
    <div>
      <span data-testid="icon-style">{iconStyle}</span>
      <span data-testid="icon-keys">
        {Object.keys(theme)
          .filter((key) => key.toLowerCase().includes("icon"))
          .toSorted()
          .join(",")}
      </span>
      <BotIcon data-testid="bot-icon" />
      {ICON_STYLES.map((style) => (
        <button
          key={style}
          onClick={() => {
            setIconStyle(style);
          }}
          type="button"
        >
          {style}
        </button>
      ))}
    </div>
  );
}

function mountHarness() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <ThemeProvider defaultModePreference="dark">
        <IconStyleHarness />
      </ThemeProvider>
    );
  });

  return {
    container,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe("icon style", () => {
  beforeEach(() => {
    // Node 26 exposes a global localStorage that is undefined without a storage
    // file. Install the test storage explicitly so the provider reads it.
    installStorage(memoryStorage());
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: originalLocalStorage,
    });
    document.documentElement.className = "";
  });

  test("defaults to Line and sets the wrapper defaults", () => {
    const { container, unmount } = mountHarness();

    try {
      const label = container.querySelector('[data-testid="icon-style"]');
      const icon = () =>
        container.querySelector<HTMLElement>('[data-testid="bot-icon"]');

      expect(label?.textContent).toBe("line");
      expect([
        icon()?.dataset.variant,
        icon()?.dataset.strokeWidth,
        icon()?.dataset.trigger,
      ]).toStrictEqual(["outline", "1.5", "auto"]);
    } finally {
      unmount();
    }
  });

  test("exposes only the accepted Icon Style API", () => {
    const { container, unmount } = mountHarness();

    try {
      expect(
        container.querySelector('[data-testid="icon-keys"]')?.textContent
      ).toBe("iconStyle,setIconStyle");
    } finally {
      unmount();
    }
  });

  test("does not accept a default Icon Style prop", () => {
    const providerProps: ComponentProps<typeof ThemeProvider> = {
      children: null,
      // @ts-expect-error The accepted provider API has no defaultIconStyle prop.
      defaultIconStyle: "solid",
    };

    expect(providerProps).toBeDefined();
  });

  test("changes the Icon Style through the provider", () => {
    const { container, unmount } = mountHarness();

    try {
      const label = container.querySelector('[data-testid="icon-style"]');
      const icon = () =>
        container.querySelector<HTMLElement>('[data-testid="bot-icon"]');

      for (const style of ICON_STYLES) {
        const button = [...container.querySelectorAll("button")].find(
          (item) => item.textContent === style
        );

        act(() => {
          button?.click();
        });

        expect(`${label?.textContent}:${icon()?.dataset.variant}`).toBe(
          `${style}:${EXPECTED_VARIANT[style]}`
        );
      }

      expect(localStorage.getItem(LOCAL_STORAGE_KEYS.ICON_STYLE)).toBe(
        "solid-tint"
      );
    } finally {
      unmount();
    }
  });

  test("keeps the accessible name and respects hidden", () => {
    const labeled = renderToStaticMarkup(<SearchIcon aria-label="Search" />);

    expect(labeled).toContain("<title>Search</title>");
    expect(labeled).toContain('role="img"');
    expect(labeled).not.toContain("aria-hidden");

    const hidden = renderToStaticMarkup(
      <SearchIcon aria-hidden="true" aria-label="Search" />
    );

    expect(hidden).not.toContain("<title>Search</title>");
    expect(hidden).toContain('aria-hidden="true"');
  });

  test("prefers an explicit title", () => {
    const titled = renderToStaticMarkup(<SearchIcon title="Custom title" />);

    expect(titled).toContain("<title>Custom title</title>");
    expect(titled).not.toContain("aria-hidden");
  });

  test("accepts an SVG string stroke width", () => {
    const html = renderToStaticMarkup(<SearchIcon strokeWidth="2" />);

    expect(html).toContain('stroke-width="2"');
  });

  test("every icon export renders a Kubai SVG", () => {
    let rendered = 0;

    for (const [name, Icon] of Object.entries(icons)) {
      const html = renderToStaticMarkup(
        createElement(Icon as ComponentType<Record<string, never>>)
      );

      if (!html.includes("kubai-icon")) {
        throw new Error(`${name} did not render a Kubai SVG`);
      }

      rendered += 1;
    }

    expect(rendered).toBe(Object.keys(icons).length);
  });
});
