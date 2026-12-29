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

const SHADOW_STEPS = [
  { className: "shadow-2xs", label: "2xs" },
  { className: "shadow-xs", label: "xs" },
  { className: "shadow-sm", label: "sm" },
  { className: "shadow-md", label: "md" },
  { className: "shadow-lg", label: "lg" },
  { className: "shadow-xl", label: "xl" },
  { className: "shadow-2xl", label: "2xl" },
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
      className={`${mode} flex flex-col gap-3 rounded-lg border border-border bg-background p-4 text-foreground shadow-sm`}
      data-theme={themeId}
    >
      <header className="flex items-baseline justify-between">
        <strong className="text-md">{themeId}</strong>
        <span className="text-muted-foreground text-xs">{mode}</span>
      </header>
      <div className="grid grid-cols-3 gap-2">
        {SWATCH_TOKENS.map(({ fill, ink, label }) => (
          <div
            className="rounded-md border border-border px-2.5 py-2 font-medium text-xs"
            key={label}
            style={{
              background: `var(${fill})`,
              color: `var(${ink})`,
            }}
          >
            {label}
          </div>
        ))}
      </div>
    </section>
  );
}

function ElevationThemeCard({
  themeId,
  mode,
}: {
  readonly themeId: ThemeId;
  readonly mode: Mode;
}) {
  return (
    <section
      className={`${mode} flex flex-col gap-4 rounded-xl border border-border bg-background p-5 text-foreground shadow-sm`}
      data-theme={themeId}
    >
      <header className="flex items-baseline justify-between">
        <strong className="text-md">{themeId}</strong>
        <span className="text-muted-foreground text-xs">{mode}</span>
      </header>

      <div className="grid grid-cols-3 gap-3">
        <div className="flex flex-col gap-1 rounded-xl border border-border bg-card p-3.5">
          <span className="font-medium text-card-foreground text-xs">
            Resting card
          </span>
          <span className="text-muted-foreground text-xs">border-border</span>
        </div>

        <button
          className="flex cursor-pointer flex-col gap-1 rounded-xl border border-border bg-card p-3.5 text-left transition-[border-color,box-shadow] hover:border-border-strong hover:shadow-sm"
          type="button"
        >
          <span className="font-medium text-card-foreground text-xs">
            Hover card
          </span>
          <span className="text-muted-foreground text-xs">
            hover:border-border-strong + shadow-sm
          </span>
        </button>

        <div className="flex flex-col gap-1 rounded-xl border border-border-strong bg-card p-3.5 shadow-sm">
          <span className="font-medium text-card-foreground text-xs">
            Emphasized state
          </span>
          <span className="text-muted-foreground text-xs">
            border-border-strong + shadow-sm
          </span>
        </div>
      </div>

      <div className="grid grid-cols-7 gap-2">
        {SHADOW_STEPS.map(({ className, label }) => (
          <div
            className={`flex h-12 items-center justify-center rounded-lg border border-border bg-card font-mono text-card-foreground text-xs ${className}`}
            key={label}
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
    className="grid grid-cols-[repeat(auto-fit,minmax(320px,1fr))] gap-4 p-6"
    style={{ background: "#777" }}
  >
    {themeIds().flatMap((themeId) =>
      themeModes(themeId).map((mode) => (
        <ThemeCard key={`${themeId}:${mode}`} mode={mode} themeId={themeId} />
      ))
    )}
  </div>
);

const ElevationAndCardsView = () => (
  <div
    className="grid grid-cols-[repeat(auto-fit,minmax(520px,1fr))] gap-5 p-6"
    style={{ background: "#777" }}
  >
    {themeIds().flatMap((themeId) =>
      themeModes(themeId).map((mode) => (
        <ElevationThemeCard
          key={`${themeId}:${mode}`}
          mode={mode}
          themeId={themeId}
        />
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

/** Orthogonal hairline borders, interactive hover cards, and pure drop-shadow steps across all themes. */
export const ElevationAndCards: Story = {
  render: () => <ElevationAndCardsView />,
};
