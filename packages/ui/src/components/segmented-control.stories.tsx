import type { Meta, StoryObj } from "@storybook/react-vite";
import * as React from "react";

import { LayoutGridIcon, Table2Icon } from "../icons";
import { SegmentedControl, SegmentedControlItem } from "./segmented-control";

const meta = {
  title: "Components/Segmented Control",
  component: SegmentedControl,
} satisfies Meta<typeof SegmentedControl>;

export default meta;
type Story = StoryObj<typeof meta>;

function Row({
  disabled = false,
  label,
  size = "default",
}: {
  readonly disabled?: boolean;
  readonly label: string;
  readonly size?: "default" | "lg" | "sm";
}) {
  const [value, setValue] = React.useState("runs");

  return (
    <div className="flex flex-col gap-2">
      <span className="font-medium text-muted-foreground text-xs">{label}</span>
      <SegmentedControl
        aria-label={label}
        onValueChange={(next) => {
          if (next !== null) {
            setValue(next);
          }
        }}
        size={size}
        value={value}
      >
        <SegmentedControlItem
          className={size === "default" ? "font-normal" : undefined}
          value="overview"
        >
          Overview
        </SegmentedControlItem>
        <SegmentedControlItem
          className={size === "default" ? "font-normal" : undefined}
          disabled={disabled}
          value="runs"
        >
          Run history
        </SegmentedControlItem>
        <SegmentedControlItem
          className={size === "default" ? "font-normal" : undefined}
          disabled={disabled}
          value="settings"
        >
          Settings
        </SegmentedControlItem>
      </SegmentedControl>
    </div>
  );
}

function IconItems() {
  const [value, setValue] = React.useState("table");

  return (
    <SegmentedControl
      aria-label="Layout"
      onValueChange={(next) => {
        if (next !== null) {
          setValue(next);
        }
      }}
      value={value}
    >
      <SegmentedControlItem aria-label="Cards" value="cards">
        <LayoutGridIcon aria-hidden className="size-4" />
      </SegmentedControlItem>
      <SegmentedControlItem aria-label="Table" value="table">
        <Table2Icon aria-hidden className="size-4" />
      </SegmentedControlItem>
    </SegmentedControl>
  );
}

function CallerOverrides() {
  const [value, setValue] = React.useState("medium");

  return (
    <SegmentedControl
      aria-label="Effort"
      className="w-full"
      onValueChange={(next) => {
        if (next !== null) {
          setValue(next);
        }
      }}
      value={value}
    >
      {["low", "medium", "high"].map((item) => (
        <SegmentedControlItem
          className="min-w-0 overflow-hidden px-1! text-ellipsis text-xs sm:text-xs"
          key={item}
          value={item}
        >
          {item[0]?.toUpperCase() + item.slice(1)}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}

export const AllStatesStory: Story = {
  name: "All states",
  render: () => (
    <div className="flex min-h-screen flex-col gap-8 bg-background p-6 text-foreground">
      <Row label="Default size" />
      <Row disabled label="Default size disabled" />
      <Row label="Small" size="sm" />
      <Row label="Large" size="lg" />
      <div className="flex flex-col gap-2">
        <span className="font-medium text-muted-foreground text-xs">
          Icon items
        </span>
        <IconItems />
      </div>
      <div className="flex flex-col gap-2">
        <span className="font-medium text-muted-foreground text-xs">
          Caller overrides
        </span>
        <CallerOverrides />
      </div>
    </div>
  ),
};
