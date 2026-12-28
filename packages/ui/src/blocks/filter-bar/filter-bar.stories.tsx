import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  Bolt,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  CircleSlashIcon,
  CircleStopIcon,
  CircleXIcon,
  CopyIcon,
  EyeIcon,
  Palette,
  UsersIcon,
} from "@workspace/ui/icons";
import { useState } from "react";
import { userEvent, within } from "storybook/test";

import { cn } from "../../lib/utils";
import { Filter, FilterBar, FilterTrigger } from "./filter-bar";
import type { FilterCondition, FilterField } from "./filter-bar";

function Avatar({ initial }: { initial: string }) {
  return (
    <span className="flex size-full items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground">
      {initial}
    </span>
  );
}

const FILTER_FIELDS: readonly FilterField[] = [
  {
    id: "status",
    label: "Status",
    icon: CircleCheckIcon,
    options: [
      { value: "triage", label: "Triage", icon: CircleAlertIcon },
      { value: "backlog", label: "Backlog", icon: CircleSlashIcon },
      { value: "todo", label: "Todo", icon: CircleHelpIcon },
      { value: "in_progress", label: "In Progress", icon: CircleStopIcon },
      { value: "in_review", label: "In Review", icon: EyeIcon },
      { value: "done", label: "Done", icon: CircleCheckIcon },
      { value: "canceled", label: "Canceled", icon: CircleXIcon },
      { value: "duplicate", label: "Duplicate", icon: CopyIcon },
    ],
  },
  {
    id: "priority",
    label: "Priority",
    icon: Bolt,
    multiple: false,
    options: [
      { value: "none", label: "No priority", icon: CircleSlashIcon },
      { value: "urgent", label: "Urgent", icon: AlertTriangleIcon },
      { value: "high", label: "High", icon: ArrowUpRightIcon },
      { value: "medium", label: "Medium", icon: ArrowRightIcon },
      { value: "low", label: "Low", icon: ArrowDownIcon },
    ],
  },
  {
    id: "assignee",
    label: "Assignee",
    icon: UsersIcon,
    options: [
      { value: "none", label: "No assignee", icon: CircleSlashIcon },
      { value: "hu", label: "Hu Yunxiu", avatar: <Avatar initial="H" /> },
      { value: "ada", label: "Ada Park", avatar: <Avatar initial="A" /> },
      { value: "mina", label: "Mina Li", avatar: <Avatar initial="M" /> },
    ],
  },
  {
    id: "label",
    label: "Label",
    icon: Palette,
    options: [
      { value: "bug", label: "Bug" },
      { value: "feature", label: "Feature" },
      { value: "improvement", label: "Improvement" },
      { value: "docs", label: "Docs" },
      { value: "design", label: "Design" },
      { value: "ops", label: "Ops" },
      { value: "research", label: "Research" },
      { value: "security", label: "Security" },
    ],
  },
];

type FilterDemoProps = {
  initialValue?: FilterCondition[];
  widthClassName?: string;
};

function FilterDemo({
  initialValue = [],
  widthClassName = "max-w-3xl",
}: FilterDemoProps) {
  const [value, setValue] = useState<FilterCondition[]>(initialValue);

  return (
    <div
      className={cn("mx-auto flex w-full flex-col gap-3 p-6", widthClassName)}
    >
      <Filter fields={FILTER_FIELDS} onValueChange={setValue} value={value}>
        <div className="flex justify-end">
          <FilterTrigger shortcut="f" />
        </div>
        <FilterBar />
      </Filter>
    </div>
  );
}

const meta = {
  title: "Blocks/FilterBar",
  component: FilterDemo,
  args: {
    initialValue: [],
    widthClassName: "max-w-3xl",
  },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof FilterDemo>;

export default meta;
type Story = StoryObj<typeof FilterDemo>;

export const Empty: Story = {};

export const Active: Story = {
  args: {
    initialValue: [
      { fieldId: "status", operator: "is", values: ["in_progress"] },
      { fieldId: "priority", operator: "is", values: ["high"] },
    ],
  },
};

export const ValueMenu: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Filter" }));
    await userEvent.click(canvas.getByRole("option", { name: "Status" }));
  },
};

export const Multiple: Story = {
  args: {
    initialValue: [
      {
        fieldId: "status",
        operator: "is",
        values: ["todo", "in_progress", "done"],
      },
      {
        fieldId: "assignee",
        operator: "is",
        values: ["hu", "ada", "mina"],
      },
      {
        fieldId: "label",
        operator: "isNot",
        values: ["bug", "design", "ops", "security"],
      },
    ],
  },
};

export const ManyChips: Story = {
  args: {
    widthClassName: "max-w-xl",
    initialValue: [
      {
        fieldId: "status",
        operator: "is",
        values: ["triage", "todo", "in_progress", "done"],
      },
      { fieldId: "priority", operator: "is", values: ["urgent"] },
      {
        fieldId: "assignee",
        operator: "is",
        values: ["hu", "ada", "mina"],
      },
      {
        fieldId: "label",
        operator: "is",
        values: ["bug", "feature", "improvement", "docs", "design"],
      },
    ],
  },
};

export const NoResults: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Filter" }));
    await userEvent.type(
      canvas.getByRole("combobox", { name: "Search filters" }),
      "zzzz"
    );
  },
};
