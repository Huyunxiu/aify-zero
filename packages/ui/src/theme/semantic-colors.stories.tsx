import type { Meta, StoryObj } from "@storybook/react-vite";

import { lchToCss, lchToHex } from "./lch";
import type { Lch } from "./lch";
import { buildPalette, SEMANTIC_COLORS, SEMANTIC_NAMES } from "./palette";
import type { Mode, SemanticName } from "./palette";
import { buildColorTokens } from "./recipe";
import type { ColorTokenName } from "./recipe";
import { systemTheme } from "./themes/system";

/** The steps the strip draws: both ends and the middle where the ramps peak. */
const STEPS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100] as const;

/** The step `--warning` takes in each mode, so the amber strip can point at it. */
const WARNING_STEPS: Readonly<Record<Mode, number>> = { light: 60, dark: 70 };

/** A status fill and the text that reads on it. */
const STATUS_TOKENS = [
  ["destructive", "destructive-foreground"],
  ["warning", "warning-foreground"],
  ["info", "info-foreground"],
  ["success", "success-foreground"],
] as const satisfies readonly (readonly [ColorTokenName, ColorTokenName])[];

const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

/** One ramp step, with its number under the block. */
const Swatch = ({
  color,
  step,
  marked,
}: {
  color: Lch;
  step: number;
  marked: boolean;
}) => (
  <div
    style={{
      display: "flex",
      flex: 1,
      flexDirection: "column",
      gap: 4,
      minWidth: 0,
    }}
  >
    <div
      style={{
        background: lchToCss(color),
        borderRadius: 4,
        height: 32,
        outline: marked ? "2px solid currentColor" : "none",
        outlineOffset: marked ? 1 : 0,
      }}
      title={`step ${step}: ${lchToCss(color)}`}
    />
    <span
      style={{
        fontFamily: MONO,
        fontSize: 10,
        opacity: 0.7,
        textAlign: "center",
      }}
    >
      {marked ? `${step} warning` : step}
    </span>
  </div>
);

/** One color of the palette: its configured hue and chroma, then every step. */
const RampRow = ({
  mode,
  name,
  palette,
}: {
  mode: Mode;
  name: SemanticName;
  palette: ReturnType<typeof buildPalette>;
}) => {
  const config = SEMANTIC_COLORS[name];
  return (
    <div
      style={{
        alignItems: "center",
        display: "grid",
        gap: 12,
        gridTemplateColumns: "120px 1fr",
      }}
    >
      <div style={{ minWidth: 0 }}>
        <div style={{ fontWeight: 600 }}>{name}</div>
        <div style={{ fontFamily: MONO, fontSize: 11, opacity: 0.7 }}>
          hue {config.hue} · chroma {config.chroma}
        </div>
      </div>
      <div style={{ display: "flex", gap: 4 }}>
        {STEPS.map((step) => (
          <Swatch
            color={palette[name][step]}
            key={step}
            marked={name === "amber" && step === WARNING_STEPS[mode]}
            step={step}
          />
        ))}
      </div>
    </div>
  );
};

/** One status token in its three uses, with the resolved values beside it. */
const StatusRow = ({
  colors,
  foreground,
  token,
}: {
  colors: ReturnType<typeof buildColorTokens>;
  foreground: ColorTokenName;
  token: ColorTokenName;
}) => {
  const fill = colors[token];
  const ink = colors[foreground];
  return (
    <div
      style={{
        alignItems: "start",
        display: "grid",
        gap: 12,
        gridTemplateColumns: "120px 1fr",
      }}
    >
      <div style={{ minWidth: 0 }}>
        <div style={{ fontWeight: 600 }}>{token}</div>
        <div style={{ fontFamily: MONO, fontSize: 11, opacity: 0.8 }}>
          <div>
            {lchToCss(fill)} · {lchToHex(fill)}
          </div>
          <div>
            fg {lchToCss(ink)} · {lchToHex(ink)}
          </div>
        </div>
      </div>
      <div
        style={{
          alignItems: "center",
          display: "flex",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <span style={{ color: lchToCss(fill), fontSize: 18, fontWeight: 600 }}>
          Aa {token}
        </span>
        <span
          style={{
            background: lchToCss(fill),
            borderRadius: 999,
            color: lchToCss(ink),
            padding: "4px 12px",
          }}
        >
          Aa {token}
        </span>
        <span
          style={{
            background: lchToCss(colors.background),
            border: `1px solid ${lchToCss(fill)}`,
            borderRadius: 999,
            color: lchToCss(fill),
            padding: "3px 11px",
          }}
        >
          Aa {token}
        </span>
      </div>
    </div>
  );
};

/** One mode: its ramps and its status tokens, drawn on its own background. */
const ModeColumn = ({ mode }: { mode: Mode }) => {
  const palette = buildPalette(systemTheme, mode);
  const colors = buildColorTokens(palette, mode);
  return (
    <section
      style={{
        background: lchToCss(colors.background),
        borderRadius: 12,
        color: lchToCss(colors.foreground),
        display: "flex",
        flexDirection: "column",
        gap: 24,
        minWidth: 0,
        padding: 20,
      }}
    >
      <h2
        style={{
          fontSize: 13,
          letterSpacing: 1,
          margin: 0,
          textTransform: "uppercase",
        }}
      >
        {mode}
      </h2>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {SEMANTIC_NAMES.map((name) => (
          <RampRow key={name} mode={mode} name={name} palette={palette} />
        ))}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        {STATUS_TOKENS.map(([token, foreground]) => (
          <StatusRow
            colors={colors}
            foreground={foreground}
            key={token}
            token={token}
          />
        ))}
      </div>
    </section>
  );
};

const SemanticColors = () => (
  <div
    style={{
      background: "#777",
      display: "flex",
      flexDirection: "column",
      fontFamily: "ui-sans-serif, system-ui, sans-serif",
      gap: 16,
      padding: 24,
    }}
  >
    <p style={{ color: "#fff", fontFamily: MONO, fontSize: 12, margin: 0 }}>
      system theme · amber hue {SEMANTIC_COLORS.amber.hue} · chroma{" "}
      {SEMANTIC_COLORS.amber.chroma}
    </p>
    <div
      style={{
        alignItems: "start",
        display: "grid",
        gap: 16,
        gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
      }}
    >
      <ModeColumn mode="light" />
      <ModeColumn mode="dark" />
    </div>
  </div>
);

const meta = {
  title: "Theme/SemanticColors",
  parameters: { layout: "fullscreen" },
  render: () => <SemanticColors />,
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

/** The system palette in both modes, for a visual check of the ramps and tokens. */
export const Overview: Story = {};
