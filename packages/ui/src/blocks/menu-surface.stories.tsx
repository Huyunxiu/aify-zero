import type { Meta, StoryObj } from "@storybook/react-vite";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/dropdown-menu";

/**
 * The same menu over the same page at five fill levels, so one screenshot answers
 * "how much of the page should a menu show". The winner moves into the three menu
 * components; this story is the comparison that picks it.
 */

const LINES = [
  "Row one of the page behind the menu",
  "Row two, a longer line that reaches further",
  "Row three of the page behind the menu",
  "Row four, another line with a longer tail",
  "Row five of the page behind the menu",
];

/** The fill levels under test. The empty class is the menu as it ships today. */
const FILLS = [
  { label: "70 (now)", className: "" },
  { label: "80", className: "bg-popover/80" },
  { label: "85", className: "bg-popover/85" },
  { label: "90", className: "bg-popover/90" },
  { label: "100 (opaque)", className: "bg-popover" },
] as const;

const Page = () => (
  <div className="space-y-1.5">
    {LINES.map((line) => (
      <p key={line} className="text-sm leading-6">
        {line}
      </p>
    ))}
    <div className="mt-3 rounded-md border border-border p-2 text-xs">
      A panel with a border, so the backdrop has an edge
    </div>
    <div className="mt-2 rounded-md bg-muted p-2 text-xs text-muted-foreground">
      A quiet surface under the menu
    </div>
  </div>
);

const Column = ({
  fill,
  label,
}: {
  readonly fill: string;
  readonly label: string;
}) => (
  <div className="w-52">
    <p className="mb-2 font-mono text-xs text-muted-foreground">{label}</p>
    <div className="relative">
      <DropdownMenu open>
        <DropdownMenuTrigger className="mb-2 h-7 w-full rounded-md border border-input px-2 text-xs">
          Menu at {label}
        </DropdownMenuTrigger>
        <DropdownMenuContent className={fill}>
          <DropdownMenuItem>Rename</DropdownMenuItem>
          <DropdownMenuItem>Duplicate</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem>Delete</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Page />
    </div>
  </div>
);

const meta = {
  title: "Blocks/MenuSurface",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

export const FillComparison: Story = {
  render: () => (
    <div className="flex min-h-screen gap-6 bg-background p-6 text-foreground">
      {FILLS.map((fill) => (
        <Column key={fill.label} fill={fill.className} label={fill.label} />
      ))}
    </div>
  ),
};
