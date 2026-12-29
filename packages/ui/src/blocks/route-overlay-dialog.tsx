import { Dialog, DialogContent } from "@workspace/ui/components/dialog";
import { ROUTE_OVERLAY_PROPS } from "@workspace/ui/lib/modal-layer";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";

type RouteOverlayDialogProps = {
  readonly children: React.ReactNode;
  readonly className?: string;
  /** Run when the reader closes the dialog, by Escape or by its own control. */
  readonly onClose: () => void;
};

/**
 * The element that had focus when the overlay first rendered.
 *
 * A route overlay opens from an address, not from a trigger. The dialog library
 * then has no trigger to return to, and it falls back to the last element that
 * it remembered from an earlier dialog. That element can be the Composer of a
 * session that the reader left long ago. This value keeps the real opener.
 */
function useOpener(): HTMLElement | null {
  const [opener] = React.useState<HTMLElement | null>(() => {
    if (typeof document === "undefined") {
      return null;
    }
    const active = document.activeElement;

    return active instanceof HTMLElement && active !== document.body
      ? active
      : null;
  });

  return opener;
}

/**
 * The dialog that draws one route over the session.
 *
 * Focus returns to the element that opened the overlay, and only while that
 * element still exists. When nothing had focus, the overlay leaves focus alone
 * as it closes, so focus cannot jump into the session behind it.
 */
export function RouteOverlayDialog({
  children,
  className,
  onClose,
}: RouteOverlayDialogProps) {
  const opener = useOpener();
  const finalFocus = React.useMemo(
    () =>
      opener !== null && opener.isConnected ? () => opener : ("none" as const),
    [opener]
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <DialogContent
        {...ROUTE_OVERLAY_PROPS}
        className={cn("border-0 shadow-none", className)}
        finalFocus={finalFocus}
        showCloseButton={false}
      >
        {children}
      </DialogContent>
    </Dialog>
  );
}
