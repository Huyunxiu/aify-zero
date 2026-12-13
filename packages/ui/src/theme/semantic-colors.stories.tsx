import type { Meta, StoryObj } from "@storybook/react-vite";

import { themeIds, themeModes } from "./registry";
import type { Mode, ThemeId } from "./registry";

const SWATCH_TOKENS = [
  { fill: "--aify-bg-page", ink: "--aify-text-primary", label: "page" },
  { fill: "--aify-bg-sidebar", ink: "--aify-text-sidebar", label: "sidebar" },
  { fill: "--aify-bg-card", ink: "--aify-text-card", label: "card" },
  { fill: "--aify-bg-popover", ink: "--aify-text-popover", label: "popover" },
  { fill: "--aify-brand", ink: "--aify-text-on-brand", label: "brand" },
  {
    fill: "--aify-status-success",
    ink: "--aify-text-on-success",
    label: "success",
  },
  {
    fill: "--aify-status-warning",
    ink: "--aify-text-on-warning",
    label: "warning",
  },
  { fill: "--aify-status-info", ink: "--aify-text-on-info", label: "info" },
  {
    fill: "--aify-status-destructive",
    ink: "--aify-text-on-destructive",
    label: "destructive",
  },
] as const;

function ThemeCard({
  themeId,
  mode,
}: {
  readonly themeId: ThemeId;
  readonly mode: Mode;
}) {
  return (
    <section
      className={mode}
      data-theme={themeId}
      style={{
        background: "var(--aify-bg-page)",
        border: "1px solid var(--aify-border)",
        borderRadius: "var(--aify-radius)",
        boxShadow: "var(--aify-shadow-sm)",
        color: "var(--aify-text-primary)",
        display: "flex",
        flexDirection: "column",
        gap: 12,
        padding: 16,
      }}
    >
      <header
        style={{
          alignItems: "baseline",
          display: "flex",
          justifyContent: "space-between",
        }}
      >
        <strong style={{ fontSize: 14 }}>{themeId}</strong>
        <span style={{ color: "var(--aify-text-muted)", fontSize: 12 }}>
          {mode}
        </span>
      </header>
      <div
        style={{
          display: "grid",
          gap: 8,
          gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
        }}
      >
        {SWATCH_TOKENS.map(({ fill, ink, label }) => (
          <div
            key={label}
            style={{
              background: `var(${fill})`,
              border: "1px solid var(--aify-border)",
              borderRadius: 6,
              color: `var(${ink})`,
              fontSize: 11,
              fontWeight: 500,
              padding: "8px 10px",
            }}
          >
            {label}
          </div>
        ))}
      </div>
    </section>
  );
}

const SemanticColors = () => (
  <div
    style={{
      background: "#777",
      display: "grid",
      gap: 16,
      gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
      padding: 24,
    }}
  >
    {themeIds().flatMap((themeId) =>
      themeModes(themeId).map((mode) => (
        <ThemeCard key={`${themeId}:${mode}`} mode={mode} themeId={themeId} />
      ))
    )}
  </div>
);

const meta = {
  title: "Theme/SemanticColors",
  parameters: { layout: "fullscreen" },
  render: () => <SemanticColors />,
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

/** All shipped themes and modes rendered through their CSS Theme Tokens. */
export const Overview: Story = {};
