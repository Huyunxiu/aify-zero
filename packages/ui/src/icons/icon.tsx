import type {
  KubaiIconComponent,
  KubaiIconProps,
} from "kubai-icons-react/line";
import type { ForwardRefExoticComponent, RefAttributes } from "react";
import { forwardRef } from "react";

import { useOptionalTheme } from "../blocks/theme-provider";
import { DEFAULT_ICON_STYLE, ICON_STROKE_WIDTH } from "../theme";
import type { IconStyle } from "../theme";

const VARIANT_BY_STYLE: Record<
  IconStyle,
  NonNullable<KubaiIconProps["variant"]>
> = {
  line: "outline",
  "line-duo": "line-duo",
  solid: "fill",
  "solid-tint": "solid-tint",
};

/** The props that every interface icon accepts. */
export type IconProps = Omit<KubaiIconProps, "strokeWidth" | "variant"> & {
  /** The Kubai line icon takes a number; the SVG prop can carry a string. */
  strokeWidth?: number | string;
};

/** One interface icon, in the Icon Style that the ThemeProvider selects. */
export type IconComponent = ForwardRefExoticComponent<
  IconProps & RefAttributes<SVGSVGElement>
>;

/** Optional defaults that change one icon without changing the shared weight. */
type IconOptions = {
  /** A view box that scales the glyph inside its box. */
  readonly viewBox?: string;
  /** The line weight when the caller does not set `strokeWidth`. */
  readonly strokeWidth?: number;
};

/**
 * Makes a named icon component for one Kubai line icon.
 *
 * The wrapper reads the Icon Style from the ThemeProvider, so every icon
 * follows one setting. A story or a test without a provider gets the default
 * Icon Style. The wrapper also keeps the interface line weight and lets a
 * button, link, or menu item play the icon motion.
 */
export function createIcon(
  displayName: string,
  Icon: KubaiIconComponent,
  options: IconOptions = {}
): IconComponent {
  const defaultStrokeWidth = options.strokeWidth ?? ICON_STROKE_WIDTH;
  const WrappedIcon = forwardRef<SVGSVGElement, IconProps>(
    function InterfaceIcon(
      { "aria-label": ariaLabel, strokeWidth, title, trigger, ...props },
      ref
    ) {
      const theme = useOptionalTheme();
      const style = theme?.iconStyle ?? DEFAULT_ICON_STYLE;
      const hidden =
        props["aria-hidden"] === true || props["aria-hidden"] === "true";
      const accessibleTitle =
        title ?? (ariaLabel !== undefined && !hidden ? ariaLabel : undefined);
      const lineWidth =
        strokeWidth === undefined
          ? defaultStrokeWidth
          : typeof strokeWidth === "number"
            ? strokeWidth
            : Number(strokeWidth);

      return (
        <Icon
          {...props}
          {...(options.viewBox === undefined
            ? {}
            : { viewBox: options.viewBox })}
          aria-label={ariaLabel}
          ref={ref}
          strokeWidth={
            Number.isFinite(lineWidth) ? lineWidth : defaultStrokeWidth
          }
          title={accessibleTitle}
          trigger={trigger ?? "auto"}
          variant={VARIANT_BY_STYLE[style]}
        />
      );
    }
  );

  WrappedIcon.displayName = displayName;

  return WrappedIcon;
}
