import { Unreachable } from "@repo/cloud-ui/unreachable";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import type { ReactNode } from "react";

/** The console's content column, under the shell's crumb line or title. */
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
        "mx-auto flex w-full max-w-7xl flex-col gap-10 px-4 pt-4 pb-16 md:px-8 md:pt-5",
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * What a page shows when its first read failed. Unreachable gets the shared
 * retry state; anything else names the error with a retry.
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
    <div className="flex flex-col items-start gap-3 py-10">
      <p role="alert" className="text-sm text-status-critical">
        {error ?? "Request failed"}
      </p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}
