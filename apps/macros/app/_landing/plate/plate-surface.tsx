import { cn } from "@repo/ui/utils";
import type { ReactNode } from "react";

/** The white plate a page's content is served on, curved at both ends. */
export function PlateSurface({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={cn("paper plate-surface", className)}>{children}</div>;
}
