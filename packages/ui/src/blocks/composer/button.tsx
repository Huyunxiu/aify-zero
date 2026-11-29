import { InputGroupButton } from "@workspace/ui/components/input-group";
import type { ComponentProps } from "react";
import { Children } from "react";

export type ComposerButtonProps = ComponentProps<typeof InputGroupButton>;

/**
 * A button of the composer toolbar.
 *
 * The size follows the content: one glyph makes a square icon button, and more
 * than one child makes a labelled button.
 */
export const ComposerButton = ({
  className,
  size,
  variant = "ghost",
  ...props
}: ComposerButtonProps) => (
  <InputGroupButton
    className={className}
    size={size ?? (Children.count(props.children) > 1 ? "sm" : "icon-sm")}
    type="button"
    variant={variant}
    {...props}
  />
);
