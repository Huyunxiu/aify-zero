import { cn } from "@workspace/ui/lib/utils";
import type { ReactNode } from "react";

export type PageContentSize = "detail" | "list";

const SIZE_CLASSES: Record<PageContentSize, string> = {
  detail: "max-w-5xl gap-8 pt-6 pb-16",
  list: "max-w-6xl pt-5 pb-10",
};

/** The centered content column of a page. */
export function PageContent({
  children,
  className,
  size,
}: {
  readonly children: ReactNode;
  readonly className?: string;
  readonly size: PageContentSize;
}) {
  return (
    <div
      className={cn(
        "mx-auto flex w-full flex-col px-[clamp(0.75rem,3vw,2.5rem)]",
        SIZE_CLASSES[size],
        className
      )}
      data-slot="page-content"
    >
      {children}
    </div>
  );
}
