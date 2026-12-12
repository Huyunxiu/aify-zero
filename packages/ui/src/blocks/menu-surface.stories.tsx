import type { Meta, StoryObj } from "@storybook/react-vite";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/dropdown-menu";

/**
 * The same menu over the same page at several fills and several blur radii, so one
 * screenshot answers "how much of the page should a menu show, and how soft should the
 * edge of the page be". The winner moves into the three menu components; this story is
 * the comparison that picks it.
 */

const LINES = [
  "Row one of the page behind the menu",
  "Row two, a longer line that reaches further",
  "Row three of the page behind the menu",
  "Row four, another line with a longer tail",
];

/** The fill levels under test. The empty class is the fill the menu ships with. */
const FILLS = [
  { label: "70", className: "" },
  { label: "80", className: "bg-popover/80" },
  { label: "85", className: "bg-popover/85" },
  { label: "90", className: "bg-popover/90" },
  { label: "100", className: "bg-popover" },
] as const;

/** The blur radii under test. The empty class is the radius the menu ships with. */
const BLURS = [
  { label: "md 12px", className: "" },
  { label: "lg 16px", className: "backdrop-blur-lg" },
  { label: "xl 24px", className: "backdrop-blur-xl" },
  { label: "2xl 40px", className: "backdrop-blur-2xl" },
] as const;

/** The grid keeps the two fills a person would pick, against every radius. */
const GRID_FILLS = [
  { label: "70", className: "" },
  { label: "90", className: "bg-popover/90" },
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
  </div>
);

const Column = ({
  fill,
  blur = "",
  label,
}: {
  readonly fill: string;
  readonly blur?: string;
  readonly label: string;
}) => (
  <div className="w-52">
    <p className="mb-2 font-mono text-xs text-muted-foreground">{label}</p>
    <div className="relative">
      <DropdownMenu open>
        <DropdownMenuTrigger className="mb-2 h-7 w-full rounded-md border border-input px-2 text-xs">
          {label}
        </DropdownMenuTrigger>
        <DropdownMenuContent className={`${fill} ${blur}`}>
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

/** One row: the five fills at the radius the menu ships with. */
export const FillComparison: Story = {
  render: () => (
    <div className="flex min-h-screen gap-6 bg-background p-6 text-foreground">
      {FILLS.map((fill) => (
        <Column key={fill.label} fill={fill.className} label={fill.label} />
      ))}
    </div>
  ),
};

/** How the fill and the radius read together: three fills against four radii. */
export const FillAndBlur: Story = {
  render: () => (
    <div className="min-h-screen space-y-5 bg-background p-6 text-foreground">
      {GRID_FILLS.map((fill) => (
        <div key={fill.label}>
          <p className="mb-2 font-mono text-xs text-foreground">
            fill {fill.label}
          </p>
          <div className="flex gap-6">
            {BLURS.map((blur) => (
              <Column
                key={blur.label}
                blur={blur.className}
                fill={fill.className}
                label={`blur ${blur.label}`}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  ),
};
