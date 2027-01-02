import { cva } from "class-variance-authority"
import type { ComponentProps, ReactNode } from "react"

import { cn } from "@workspace/ui/lib/utils"

type BannerTone = "info" | "warning" | "destructive" | "success"
type BannerSize = "default" | "compact"

const bannerVariants = cva(
  "flex min-w-0 flex-wrap items-center gap-2 rounded-lg border px-3 text-xs",
  {
    variants: {
      size: {
        default: "py-2",
        compact: "min-h-8 py-0",
      },
      tone: {
        info: "border-info/20 bg-info/10 text-info",
        warning: "border-warning/40 bg-warning/10 text-warning",
        destructive:
          "border-destructive/40 bg-destructive/10 text-destructive",
        success: "border-success/30 bg-success/10 text-success",
      },
    },
    defaultVariants: { size: "default", tone: "info" },
  }
)

function Banner({
  action,
  children,
  className,
  icon,
  size = "default",
  tone = "info",
  ...props
}: ComponentProps<"div"> & {
  action?: ReactNode
  icon?: ReactNode
  size?: BannerSize
  tone?: BannerTone
}) {
  return (
    <div
      className={cn(bannerVariants({ size, tone }), className)}
      data-size={size}
      data-slot="banner"
      data-tone={tone}
      {...props}
    >
      {icon === undefined ? null : (
        <span className="shrink-0" data-slot="banner-icon">
          {icon}
        </span>
      )}
      <div className="min-w-0 flex-1" data-slot="banner-content">
        {children}
      </div>
      {action === undefined ? null : (
        <div className="shrink-0" data-slot="banner-action">
          {action}
        </div>
      )}
    </div>
  )
}

export { Banner }
export type { BannerSize, BannerTone }
