import * as React from "react"
import * as DialogPrimitive from "@ui-sdk/react/dialog"
import { cva } from "class-variance-authority"

import { cn } from "@workspace/ui/lib/utils"
import { Button } from "@workspace/ui/components/button"
import { XIcon } from "@workspace/ui/icons"

/**
 * True inside a dialog whose visible child panel, not the content, is the
 * surface. A transparent wrapper has no surface of its own, so the panel marks
 * itself as `dialog`.
 */
const DialogSurfaceContext = React.createContext(false)

export const useDialogSurface = (): boolean =>
  React.useContext(DialogSurfaceContext)

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Dialog>) {
  return <DialogPrimitive.Dialog {...props} />
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.DialogTrigger>) {
  return <DialogPrimitive.DialogTrigger {...props} />
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.DialogClose>) {
  return <DialogPrimitive.DialogClose {...props} />
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.DialogBackdrop>) {
  return (
    <DialogPrimitive.DialogBackdrop
      className={cn(
        "fixed inset-0 isolate z-50 bg-black/40 duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0 data-closed:fill-mode-forwards",
        className
      )}
      {...props}
      data-part="dialog-backdrop"
    />
  )
}

const dialogContentVariants = cva(
  "fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 text-sm duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:fill-mode-forwards data-closed:zoom-out-95",
  {
    variants: {
      size: {
        default: "sm:max-w-sm",
        medium: "sm:max-w-md",
        large: "sm:max-w-3xl",
      },
      surface: {
        self: "rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-xl",
        child: "border-0 bg-transparent p-0 shadow-none",
      },
    },
    defaultVariants: {
      size: "default",
      surface: "self",
    },
  }
)

function DialogContent({
  className,
  children,
  showCloseButton = true,
  size = "default",
  surface = "self",
  ...props
}: Omit<
  React.ComponentProps<typeof DialogPrimitive.DialogContent>,
  "children"
> & {
  children?: React.ReactNode
  showCloseButton?: boolean
  size?: "default" | "medium" | "large"
  /**
   * Which element carries `data-part="dialog"`. `self` (default) marks this
   * content. `child` leaves it unmarked, for a transparent full-screen wrapper
   * around a visible panel; the panel marks itself with `useDialogSurface`.
   */
  surface?: "self" | "child"
}) {
  return (
    <>
      <DialogOverlay />
      <DialogSurfaceContext.Provider value={surface === "child"}>
        <DialogPrimitive.DialogContent
          data-size={size}
          className={cn(dialogContentVariants({ size, surface }), className)}
          {...props}
          data-part={surface === "self" ? "dialog" : undefined}
        >
          {children}
          {showCloseButton && (
            <DialogPrimitive.DialogClose
              render={
                <Button
                  variant="ghost"
                  className="absolute top-2 right-2"
                  size="icon-sm"
                />
              }
            >
              <XIcon
              />
              <span className="sr-only">Close</span>
            </DialogPrimitive.DialogClose>
          )}
        </DialogPrimitive.DialogContent>
      </DialogSurfaceContext.Provider>
    </>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2", className)}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  showDivider = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
  showDivider?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl p-4 sm:flex-row sm:justify-end",
        showDivider ? "border-t" : "border-t-0",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.DialogClose render={<Button variant="outline" />}>
          Close
        </DialogPrimitive.DialogClose>
      )}
    </div>
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.DialogTitle>) {
  return (
    <DialogPrimitive.DialogTitle
      className={cn(
        "font-heading text-base leading-none font-medium",
        className
      )}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.DialogDescription>) {
  return (
    <DialogPrimitive.DialogDescription
      className={cn(
        "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogTitle,
  DialogTrigger,
}
