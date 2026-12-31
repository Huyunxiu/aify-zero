import { cn } from "cn"
import * as React from "react"
import * as ResizablePrimitive from "react-resizable-panels"

import "./resizable.css"

const DEFAULT_GRIP_LENGTH = 96

// 面板尺寸写在外层元素的内联 flex-grow 上（className 落在内层 div），
// 过渡只能从组挂到后代上。邻栏必须跟着重排，没有 transform 等价物。
const panelMotionClasses = [
  "motion-safe:[&_[data-slot=resizable-panel]]:transition-[flex-grow]",
  "motion-safe:[&_[data-slot=resizable-panel]]:duration-[250ms]",
  "motion-safe:[&_[data-slot=resizable-panel]]:ease-[cubic-bezier(0.23,1,0.32,1)]",
  // Closing gives the space back sooner than opening takes it.
  "motion-safe:[&[data-panel-open=false]_[data-slot=resizable-panel]]:duration-[200ms]",
  // 拖动分隔条时尺寸要 1:1 跟手，过渡会带来迟滞。
  "[&:has([data-separator=active])_[data-slot=resizable-panel]]:transition-none",
]

function ResizablePanelGroup({
  className,
  ...props
}: ResizablePrimitive.GroupProps) {
  return (
    <ResizablePrimitive.Group
      data-slot="resizable-panel-group"
      className={cn(
        "flex h-full w-full aria-[orientation=vertical]:flex-col",
        panelMotionClasses,
        className
      )}
      {...props}
    />
  )
}

function ResizablePanel({ ...props }: ResizablePrimitive.PanelProps) {
  return <ResizablePrimitive.Panel data-slot="resizable-panel" {...props} />
}

function ResizableHandle({
  variant = "line",
  withHandle,
  gripLength = DEFAULT_GRIP_LENGTH,
  className,
  ...props
}: ResizablePrimitive.SeparatorProps & {
  variant?: "line" | "gutter"
  withHandle?: boolean
  /** Length of the moving grip along the gutter, in pixels. */
  gripLength?: number
}) {
  if (variant === "gutter") {
    return (
      <ResizableGutterHandle
        className={className}
        gripLength={gripLength}
        {...props}
      />
    )
  }

  return (
    <ResizablePrimitive.Separator
      data-slot="resizable-handle"
      className={cn(
        "relative flex w-px items-center justify-center bg-border after:absolute after:inset-y-0 after:left-1/2 after:w-1 after:-translate-x-1/2 aria-[orientation=horizontal]:h-px aria-[orientation=horizontal]:w-full aria-[orientation=horizontal]:after:left-0 aria-[orientation=horizontal]:after:h-1 aria-[orientation=horizontal]:after:w-full aria-[orientation=horizontal]:after:translate-x-0 aria-[orientation=horizontal]:after:-translate-y-1/2 [&[aria-orientation=horizontal]>div]:rotate-90",
        className
      )}
      {...props}
    >
      {withHandle && (
        <div className="z-10 flex h-6 w-1 shrink-0 rounded-lg bg-border" />
      )}
    </ResizablePrimitive.Separator>
  )
}

/**
 * A sidebar-style separator with a wide hit area and a moving grip.
 *
 * The hit area uses an `after` pseudo-element that extends 3px to each side.
 * The static line, the moving grip, and the hit area all belong to the same
 * element, so group-hover and group-active hit from anywhere in the hit area.
 */
function ResizableGutterHandle({
  className,
  gripLength = DEFAULT_GRIP_LENGTH,
  onPointerDown,
  onPointerEnter,
  onPointerMove,
  style,
  ...props
}: ResizablePrimitive.SeparatorProps & {
  gripLength?: number
}) {
  const gripRef = React.useRef<HTMLSpanElement>(null)
  const length = Math.max(0, gripLength)

  const recordGripPosition = (
    event: React.PointerEvent<HTMLDivElement>
  ): void => {
    const grip = gripRef.current
    if (grip === null) {
      return
    }

    const handle = event.currentTarget
    const horizontal = handle.getAttribute("aria-orientation") === "horizontal"
    const rect = handle.getBoundingClientRect()
    const size = horizontal ? rect.width : rect.height
    if (size <= 0) {
      return
    }

    const pointer = horizontal
      ? event.clientX - rect.left
      : event.clientY - rect.top
    grip.style.setProperty(
      "--resizable-gutter-position",
      `${(pointer / size) * 100}%`
    )
  }

  return (
    <ResizablePrimitive.Separator
      data-slot="resizable-handle"
      data-variant="gutter"
      className={cn(
        "group/handle relative z-10 flex w-px shrink-0 cursor-col-resize touch-none items-center justify-center bg-transparent focus-visible:outline-hidden",
        "after:absolute after:inset-y-0 after:-inset-x-[3px] after:content-['']",
        "aria-[orientation=horizontal]:h-px aria-[orientation=horizontal]:w-full aria-[orientation=horizontal]:cursor-row-resize",
        "aria-[orientation=horizontal]:after:inset-x-0 aria-[orientation=horizontal]:after:-inset-y-[3px]",
        className
      )}
      onPointerDown={(event) => {
        recordGripPosition(event)
        onPointerDown?.(event)
      }}
      onPointerEnter={(event) => {
        recordGripPosition(event)
        onPointerEnter?.(event)
      }}
      onPointerMove={(event) => {
        recordGripPosition(event)
        onPointerMove?.(event)
      }}
      style={
        {
          "--resizable-gutter-grip-length": `${length}px`,
          "--resizable-gutter-position": "50%",
          ...style,
        } as React.CSSProperties
      }
      {...props}
    >
      <span
        className={cn(
          "pointer-events-none h-full w-px bg-border transition-opacity duration-150 ease-out",
          "group-aria-[orientation=horizontal]/handle:h-px group-aria-[orientation=horizontal]/handle:w-full"
        )}
      />
      <span
        aria-hidden="true"
        className={cn(
          "resizable-gutter-grip pointer-events-none absolute z-10 h-[var(--resizable-gutter-grip-length)] w-px max-h-full -translate-x-1/2 -translate-y-1/2 rounded-[50%] bg-linear-to-b from-background via-foreground to-background opacity-0 transition-opacity duration-150 ease-out",
          "group-aria-[orientation=horizontal]/handle:h-px group-aria-[orientation=horizontal]/handle:w-[var(--resizable-gutter-grip-length)] group-aria-[orientation=horizontal]/handle:max-h-none group-aria-[orientation=horizontal]/handle:max-w-full group-aria-[orientation=horizontal]/handle:bg-linear-to-r",
          "group-hover/handle:opacity-100 group-focus-visible/handle:opacity-100 group-active/handle:opacity-100",
          // The pointer can leave the hit area while a drag is active.
          "group-data-[separator=active]/handle:opacity-100"
        )}
        data-slot="resizable-grip"
        ref={gripRef}
      />
    </ResizablePrimitive.Separator>
  )
}

export { panelMotionClasses, ResizableHandle, ResizablePanel, ResizablePanelGroup }
