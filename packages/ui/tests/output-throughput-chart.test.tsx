// @vitest-environment happy-dom

import type {
  AgentAssistantTurn,
  AgentToolSet,
  BranchMetrics,
} from "@workspace/agent-client";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, test } from "vitest";

import { SessionStatisticsPanel } from "../src/blocks/session-statistics";
import { i18n } from "../src/i18n";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const metrics: BranchMetrics = {
  durationMs: 8000,
  modelTimeMs: 6000,
  outputStreamMs: 4000,
  outputTokensPerSecond: 25,
  stepCount: 3,
  ttftCount: 2,
  ttftSumMs: 600,
  toolTimeMs: 2000,
  turnCount: 2,
  usage: {
    inputTokenDetails: {
      cacheReadTokens: 40_000,
      cacheWriteTokens: 5000,
      noCacheTokens: 20_000,
    },
    inputTokens: 65_000,
    outputTokenDetails: { reasoningTokens: 1000, textTokens: 4000 },
    outputTokens: 5000,
    totalTokens: 70_000,
  },
};

const assistantTurn = (
  id: string,
  rate: number
): AgentAssistantTurn<AgentToolSet> => ({
  content: [],
  createdAt: 0,
  id,
  performance: {
    durationMs: 1000,
    model: "test-model",
    modelTimeMs: 900,
    outputTokensPerSecond: rate,
    stepCount: 1,
    timeToFirstOutputMs: 300,
    toolTimeMs: 100,
  },
  status: "done",
  type: "assistant",
  usage: {
    inputTokenDetails: {
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      noCacheTokens: 20,
    },
    inputTokens: 20,
    outputTokenDetails: { reasoningTokens: 0, textTokens: 100 },
    outputTokens: 100,
    totalTokens: 120,
  },
});

/** Mount the panel in a DOM so Recharts receives a size and draws its SVG. */
const mountPanelDom = (turns: readonly AgentAssistantTurn<AgentToolSet>[]) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(<SessionStatisticsPanel metrics={metrics} turns={turns} />);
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
};

const renderPanelDom = (
  turns: readonly AgentAssistantTurn<AgentToolSet>[]
): string => {
  const view = mountPanelDom(turns);
  const html = view.container.innerHTML;
  view.unmount();

  return html;
};

/** The reference dots of the selected turn. */
const referenceDots = (container: HTMLElement) =>
  [...container.querySelectorAll(".recharts-reference-dot-dot")].map((dot) => ({
    cx: Number(dot.getAttribute("cx")),
    cy: Number(dot.getAttribute("cy")),
    r: Number(dot.getAttribute("r")),
    strokeWidth: Number(dot.getAttribute("stroke-width")),
  }));

/** Whether every reference dot sits fully inside the chart surface. */
const dotsAreInside = (container: HTMLElement): boolean => {
  const surface = container.querySelector(".recharts-surface");
  const width = Number(surface?.getAttribute("width"));
  const height = Number(surface?.getAttribute("height"));

  return referenceDots(container).every(({ cx, cy, r, strokeWidth }) => {
    const half = r + strokeWidth / 2;
    return (
      cx - half >= 0 &&
      cx + half <= width &&
      cy - half >= 0 &&
      cy + half <= height
    );
  });
};

/** Move the pointer to one x position of the chart and wait for Recharts. */
const hoverChartAt = async (
  container: HTMLElement,
  clientX: number
): Promise<void> => {
  const wrapper = container.querySelector<HTMLElement>(".recharts-wrapper");
  if (wrapper === null) {
    throw new Error("The chart wrapper is not rendered");
  }
  Object.defineProperty(wrapper, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      bottom: 40,
      height: 40,
      left: 0,
      right: 320,
      top: 0,
      width: 320,
      x: 0,
      y: 0,
    }),
  });
  await act(async () => {
    wrapper.dispatchEvent(
      new MouseEvent("mousemove", {
        bubbles: true,
        clientX,
        clientY: 20,
      })
    );
    // Recharts throttles mouse move through requestAnimationFrame.
    await new Promise((resolve) => {
      setTimeout(resolve, 80);
    });
  });
};

describe("the output throughput chart", () => {
  beforeAll(() => {
    // The test has no layout engine. Leave the ResponsiveContainer at its
    // initial dimension, so Recharts draws the chart from the first render.
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      value: undefined,
    });
  });

  afterEach(() => {
    void i18n.changeLanguage("en-US");
  });

  test("uses only the palette tokens of the chart", () => {
    const html = renderPanelDom([
      assistantTurn("a1", 20),
      assistantTurn("a2", 30),
    ]);

    expect(html).toContain("var(--chart-1)");
    expect(html).toContain("var(--border)");
    expect(html).toContain("var(--popover)");
    // The average line is the only dashed stroke; the crosshair is solid.
    expect(html).toContain('stroke-dasharray="3 3"');
    expect(html).not.toMatch(/#[0-9a-f]{3,8}/iu);
  });

  test("fades gradient washes under both curves", () => {
    const html = renderPanelDom([
      assistantTurn("a1", 20),
      assistantTurn("a2", 30),
    ]);

    // A flat fill would leave each area under its line as one colour.
    expect({
      cacheFill: html.includes('fill="url(#throughput-cache-wash-'),
      cacheGradient: html.includes('id="throughput-cache-wash-'),
      cacheStop: html.includes('stop-color="var(--chart-2)"'),
      fade: html.includes('stop-opacity="0"'),
      gradients: html.match(/<linearGradient/gu)?.length,
      lineSeries: html.includes("recharts-line"),
      speedGradient: html.includes('id="throughput-wash-'),
      speedStop: html.includes('stop-color="var(--chart-1)"'),
    }).toStrictEqual({
      cacheFill: true,
      cacheGradient: true,
      cacheStop: true,
      fade: true,
      gradients: 2,
      lineSeries: false,
      speedGradient: true,
      speedStop: true,
    });
  });

  test("keeps the accessible label and the chart text", async () => {
    await i18n.changeLanguage("en-US");
    const html = renderPanelDom([
      assistantTurn("a1", 20),
      assistantTurn("a2", 30),
    ]);

    expect(html).toContain(
      'aria-label="Output speed and cache hit rate of the recent turns"'
    );
    expect(html).toContain("var(--chart-2)");
    expect(html).toContain("Cache hit (%)");
  });

  test("draws a horizontal grid without axes or ticks", () => {
    const html = renderPanelDom([
      assistantTurn("a1", 20),
      assistantTurn("a2", 30),
    ]);

    expect({
      axes: html.includes("recharts-layer recharts-cartesian-axis"),
      grid: html.includes("recharts-cartesian-grid"),
      height: html.includes('height="40"'),
      tickLabels: html.includes("recharts-cartesian-axis-tick-value"),
      tickLines: html.includes("recharts-cartesian-axis-tick-lines"),
    }).toStrictEqual({
      axes: false,
      grid: true,
      height: true,
      tickLabels: false,
      tickLines: false,
    });
  });

  test("updates the header readout when the pointer picks a turn", async () => {
    const view = mountPanelDom([
      assistantTurn("a1", 20),
      assistantTurn("a2", 30),
    ]);
    try {
      expect(view.container.textContent).not.toContain("Turn 1");
      await hoverChartAt(view.container, 8);
      expect(view.container.textContent).toContain("Turn 1");
      expect(view.container.textContent).toContain("20.0 t/s");
      await hoverChartAt(view.container, 312);
      expect(view.container.textContent).toContain("Turn 2");
    } finally {
      view.unmount();
    }
  });

  test("keeps the selected dots inside the chart at both ends", async () => {
    const view = mountPanelDom([
      assistantTurn("a1", 20),
      assistantTurn("a2", 30),
    ]);
    try {
      const inside = [dotsAreInside(view.container)];
      await hoverChartAt(view.container, 8);
      inside.push(dotsAreInside(view.container));
      const left = referenceDots(view.container).map((dot) => dot.cx);
      await hoverChartAt(view.container, 312);
      inside.push(dotsAreInside(view.container));
      const right = referenceDots(view.container).map((dot) => dot.cx);

      expect({
        inside,
        left,
        right,
      }).toStrictEqual({
        inside: [true, true, true],
        left: [4, 4],
        right: [316, 316],
      });
    } finally {
      view.unmount();
    }
  });
});
