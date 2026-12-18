import { cn } from "../../lib/utils";
import { ICONS } from "./icon-set";
import type { IconName } from "./icon-set";
import { useIconEnvironment } from "./icon-style";

type Trigger = "hover" | "parent" | "auto" | "none";

export type IconProps = {
  /** The semantic name of the icon in the generated map. */
  readonly name: IconName;
  /** Width and height in pixels. */
  readonly size?: number;
  /** Extra classes for the SVG element. */
  readonly className?: string;
  /** What plays the Kubai hover motion. */
  readonly trigger?: Trigger;
  /** An accessible name. Without it, the icon is hidden from assistive technology. */
  readonly title?: string;
  /** The stroke width of the line drawing. */
  readonly strokeWidth?: number;
};

/**
 * One icon in the selected drawing.
 *
 * The line family has the generic controls that the interface uses, so the
 * prototype compares its variants. The current drawing is Lucide, the baseline.
 */
export function Icon({
  className,
  name,
  size = 16,
  strokeWidth = 1.5,
  title,
  trigger = "hover",
}: IconProps) {
  const { playAll, style } = useIconEnvironment();
  const source = ICONS[name];
  const classes = cn("shrink-0", className);

  if (style === "current") {
    const Current = source.lucide;

    return (
      <Current
        aria-hidden={title === undefined ? true : undefined}
        aria-label={title}
        className={classes}
        size={size}
        strokeWidth={strokeWidth}
      />
    );
  }

  const Kubai = source.kubai;
  const variant =
    style === "line" ? "outline" : style === "line-duo" ? "line-duo" : "fill";

  return (
    <Kubai
      className={classes}
      hover={playAll}
      size={size}
      strokeWidth={strokeWidth}
      title={title}
      trigger={trigger}
      variant={variant}
    />
  );
}
