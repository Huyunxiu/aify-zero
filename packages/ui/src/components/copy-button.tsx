import type { Button as ButtonPrimitive } from "@ui-sdk/react/button";
import type * as React from "react";
import { CheckIcon, CopyIcon } from "@workspace/ui/icons";
import { Button, buttonVariants } from "./button";
import { useCopyToClipboard } from "../hooks/use-copy-to-clipboard";
import type { VariantProps } from "class-variance-authority";

export type CopyButtonProps = React.ComponentProps<typeof ButtonPrimitive> & VariantProps<typeof buttonVariants> & { loading?: boolean } & {
  message: string | undefined;
  label: string;
}

export function CopyButton({ message, label, ...props }: CopyButtonProps) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  const handleCopy = () => {
    if (!message) {
      return;
    }

    copyToClipboard(message);
  };

  return (
    <Button
      aria-label={isCopied ? "Copied" : "Copy to clipboard"}
      onClick={handleCopy}
      size="icon"
      variant="outline"
      {...props}
    >
      {isCopied ? (
        <CheckIcon aria-hidden="true" />
      ) : (
        <CopyIcon aria-hidden="true" />
      )}
      <span className="sr-only">{label}</span>
    </Button>
  );
}
