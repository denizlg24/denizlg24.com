import { Unreachable } from "@repo/cloud-ui/unreachable";
import { cn } from "@repo/ui/utils";
import type { ReactNode } from "react";

/** The console's content column, aligned under the header's crumb. */
export function ConsolePage({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "mx-auto flex w-full max-w-7xl flex-col gap-10 px-4 pt-6 pb-16 md:px-8 md:pt-8",
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * What a page shows when its first read failed. Unreachable gets the shared
 * retry state; anything else names the error in one line.
 */
export function LoadFailure({
  error,
  unreachable,
  onRetry,
}: {
  error: string | null;
  unreachable: boolean;
  onRetry: () => void;
}) {
  if (unreachable) return <Unreachable onRetry={onRetry} />;
  return (
    <p role="alert" className="py-10 text-sm text-status-critical">
      {error ?? "Request failed"}
    </p>
  );
}
