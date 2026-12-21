import * as TabsPrimitive from "@ui-sdk/react/tabs"
import { cva, type VariantProps } from "class-variance-authority"
import { X as XIcon } from "@workspace/ui/icons"
import type * as React from "react"
import type { ReactNode } from "react"

import { cn } from "@workspace/ui/lib/utils"

function Tabs({
  className,
  orientation = "horizontal",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Tabs>) {
  return (
    <TabsPrimitive.Tabs
      data-slot="tabs"
      data-orientation={orientation}
      className={cn(
        "group/tabs flex gap-2 data-horizontal:flex-col",
        className
      )}
      {...props}
    />
  )
}

const tabsListVariants = cva(
  "group/tabs-list inline-flex w-fit items-center justify-center rounded-lg p-[3px] text-muted-foreground group-data-horizontal/tabs:h-8 group-data-vertical/tabs:h-fit group-data-vertical/tabs:flex-col data-[variant=line]:rounded-none",
  {
    variants: {
      variant: {
        default: "bg-muted",
        line: "gap-1 bg-transparent",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function TabsList({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.TabsList> &
  VariantProps<typeof tabsListVariants>) {
  return (
    <TabsPrimitive.TabsList
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(tabsListVariants({ variant }), className)}
      {...props}
    />
  )
}

function TabsTrigger({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.TabsTab>) {
  return (
    <TabsPrimitive.TabsTab
      data-slot="tabs-trigger"
      className={cn(
        "relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 text-sm font-medium whitespace-nowrap text-foreground/60 transition-all group-data-vertical/tabs:w-full group-data-vertical/tabs:justify-start hover:text-foreground disabled:pointer-events-none disabled:opacity-50 has-data-[icon=inline-end]:pr-1 has-data-[icon=inline-start]:pl-1 aria-disabled:pointer-events-none aria-disabled:opacity-50 dark:text-muted-foreground dark:hover:text-foreground group-data-[variant=default]/tabs-list:data-[selected]:shadow-sm group-data-[variant=line]/tabs-list:data-[selected]:shadow-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        "group-data-[variant=line]/tabs-list:bg-transparent group-data-[variant=line]/tabs-list:data-[selected]:bg-transparent dark:group-data-[variant=line]/tabs-list:data-[selected]:border-transparent dark:group-data-[variant=line]/tabs-list:data-[selected]:bg-transparent",
        "data-[selected]:bg-background data-[selected]:text-foreground dark:data-[selected]:border-input dark:data-[selected]:bg-input/30 dark:data-[selected]:text-foreground",
        "after:absolute after:bg-foreground after:opacity-0 after:transition-opacity group-data-horizontal/tabs:after:inset-x-0 group-data-horizontal/tabs:after:bottom-[-5px] group-data-horizontal/tabs:after:h-0.5 group-data-vertical/tabs:after:inset-y-0 group-data-vertical/tabs:after:-right-1 group-data-vertical/tabs:after:w-0.5 group-data-[variant=line]/tabs-list:data-[selected]:after:opacity-100",
        className
      )}
      {...props}
    />
  )
}

/**
 * 横向滚动的标签条。
 *
 * 标签多到放不下时只让这条滚动，不挤走右侧的操作区。
 */
function TabStripList({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.TabsList>) {
  return (
    <TabsPrimitive.TabsList
      data-slot="tab-strip-list"
      className={cn(
        "no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto",
        className
      )}
      {...props}
    />
  )
}

type TabStripTriggerProps = Omit<
  React.ComponentProps<typeof TabsPrimitive.TabsTab>,
  "children"
> & {
  children?: ReactNode
  /** 关闭这个标签；不传时不画关闭按钮。 */
  closeLabel?: string
  /** 标签文字左侧的图标。 */
  icon?: ReactNode
  onClose?: () => void
}

/**
 * 标签条里的一个标签。
 *
 * 根元素渲染成 `div`：标签里除了激活区还要放关闭按钮，原生 `button`
 * 不能嵌套 `button`。
 */
function TabStripTrigger({
  children,
  className,
  closeLabel,
  icon,
  onClose,
  ...props
}: TabStripTriggerProps) {
  const label =
    closeLabel ?? (typeof children === "string" ? children : undefined)

  return (
    <TabsPrimitive.TabsTab
      data-slot="tab-strip-trigger"
      render={<div />}
      className={cn(
        "group/tab relative isolate flex h-7 max-w-[200px] shrink-0 cursor-pointer select-none items-center overflow-hidden rounded-sm text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground data-[selected]:bg-accent data-[selected]:text-accent-foreground",
        className
      )}
      {...props}
    >
      <span
        className={cn(
          "relative z-0 flex h-full min-w-0 flex-1 items-center gap-1.5 pr-3 pl-2",
          onClose !== undefined &&
            "group-hover/tab:[mask-image:linear-gradient(to_left,transparent_0,transparent_1.5rem,#000_3rem)]"
        )}
      >
        {icon}
        {typeof children === "string" ? (
          <span className="min-w-0 truncate">{children}</span>
        ) : (
          <span className="flex min-w-0 items-center gap-1">{children}</span>
        )}
      </span>
      {onClose === undefined ? null : (
        <button
            aria-label={label}
            className="absolute top-1/2 right-1 z-20 flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-sm bg-foreground/10 text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus:opacity-100 group-hover/tab:opacity-100"
            onClick={(event) => {
              event.stopPropagation()
              onClose()
            }}
            // 焦点和按键冒泡到标签根元素会让标签被激活，关闭按钮要把它们截住。
            onFocus={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
            type="button"
          >
            <XIcon className="size-3" />
          </button>
      )}
    </TabsPrimitive.TabsTab>
  )
}

function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.TabsPanel>) {
  return (
    <TabsPrimitive.TabsPanel
      data-slot="tabs-content"
      className={cn("flex-1 text-sm outline-none", className)}
      {...props}
    />
  )
}

export {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
  TabStripList,
  TabStripTrigger,
  tabsListVariants,
}
