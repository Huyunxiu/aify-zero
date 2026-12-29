import { SidebarMenu } from "@workspace/ui/components/sidebar";
import type { ComponentProps } from "react";

import { cn } from "../../lib/utils";

/**
 * The list that holds the session rows of one Bot or one Project.
 *
 * The list has no inline padding, so its rows match the width of the Bot and
 * Project rows above them. It owns the spacing that the two call sites would
 * repeat and drift on.
 */
export function SessionList({ className, ...props }: ComponentProps<"ul">) {
  return <SidebarMenu className={cn("gap-0.5 py-2", className)} {...props} />;
}
