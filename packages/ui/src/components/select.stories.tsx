import type { Meta, StoryObj } from "@storybook/react-vite";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./select";

/**
 * Three aligned Bot menus, side by side, for the owner to choose one.
 *
 * Each menu is already open. The trigger of every variant is the same 288px by
 * 32px control with the value `Aify` and the chevron. Only the vertical padding
 * of the popup and the height of its row change, and both changes stay in this
 * story: the production defaults in `select.tsx` do not change.
 */
type Variant = {
  key: "a" | "b" | "c";
  /** The vertical padding of the popup, on each side. */
  padding: string;
  /** The height of the one row. */
  row: string;
  /** The height that the two values add up to. */
  popup: string;
  contentClassName: string;
  itemClassName: string;
};

const VARIANTS: Variant[] = [
  {
    key: "a",
    padding: "6px",
    row: "20px",
    popup: "32px",
    contentClassName: "py-1.5",
    itemClassName: "h-5 bg-accent",
  },
  {
    key: "b",
    padding: "4px",
    row: "24px",
    popup: "32px",
    contentClassName: "py-1",
    itemClassName: "h-6 bg-accent",
  },
  {
    key: "c",
    padding: "6px",
    row: "32px",
    popup: "44px",
    contentClassName: "py-1.5",
    itemClassName: "h-8 bg-accent",
  },
];

function MenuGeometryDemo() {
  return (
    <div className="flex min-h-screen flex-col items-center gap-8 bg-background p-10 text-foreground">
      <p className="text-muted-foreground text-sm">
        All three menus are open. The selected row is filled so its height is
        visible.
      </p>
      <div className="flex items-start gap-10">
        {VARIANTS.map((variant) => (
          <section
            className="flex w-72 shrink-0 flex-col gap-3"
            key={variant.key}
          >
            <header className="flex items-baseline justify-between gap-2">
              <h2 className="font-medium text-sm">{variant.key.toUpperCase()}</h2>
              <p className="text-muted-foreground text-xs">
                Padding {variant.padding} · Row {variant.row} · Popup{" "}
                {variant.popup}
              </p>
            </header>
            <Select defaultOpen defaultValue="Aify">
              <SelectTrigger
                aria-label={`Variant ${variant.key.toUpperCase()} Bot`}
                className="w-72"
                id={`menu-geometry-${variant.key}`}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent
                alignItemWithTrigger
                className={variant.contentClassName}
                data-variant={variant.key}
              >
                <SelectItem className={variant.itemClassName} value="Aify">
                  Aify
                </SelectItem>
              </SelectContent>
            </Select>
          </section>
        ))}
      </div>
    </div>
  );
}

const meta = {
  title: "Components/Select",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

/**
 * A: a 20px row with 6px above and below. The popup is 32px, the same frame as
 * the trigger.
 *
 * B: a 24px row with 4px above and below. The popup is 32px, the same frame as
 * the trigger.
 *
 * C: a 32px row with 6px above and below. The popup is 44px, 12px taller than
 * the trigger.
 */
export const MenuGeometry: Story = {
  render: () => <MenuGeometryDemo />,
};
