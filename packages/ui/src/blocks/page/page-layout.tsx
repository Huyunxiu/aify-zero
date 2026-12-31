import { cn } from "@workspace/ui/lib/utils";
import type { ComponentProps, ReactNode } from "react";

/**
 * The full-height column of a page.
 *
 * List pages pass `scrollHeader` so the header scrolls with the content.
 * Subpages keep the header above the scroll. `scroll` can be false when the
 * body owns its own scroll areas.
 */
export function PageLayout({
  children,
  className,
  header,
  scroll = true,
  scrollHeader = false,
  toolbar,
  ...props
}: {
  readonly children: ReactNode;
  readonly header: ReactNode;
  readonly scroll?: boolean;
  readonly scrollHeader?: boolean;
  readonly toolbar?: ReactNode;
} & Omit<ComponentProps<"div">, "children">) {
  const rootClassName = cn("flex h-full min-h-0 flex-col", className);

  if (scrollHeader) {
    return (
      <div data-slot="page-layout" {...props} className={rootClassName}>
        <div className="scroll-fade h-full min-h-0 overflow-y-auto">
          {header}
          {children}
        </div>
      </div>
    );
  }

  return (
    <div data-slot="page-layout" {...props} className={rootClassName}>
      {header}
      {toolbar}
      <div
        className={cn(
          "min-h-0 flex-1",
          scroll ? "scroll-fade overflow-y-auto" : "flex flex-col"
        )}
      >
        {children}
      </div>
    </div>
  );
}
