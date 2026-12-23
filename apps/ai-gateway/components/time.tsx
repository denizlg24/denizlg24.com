"use client";

import { useNow } from "@repo/console/use-now";
import { cn } from "@repo/ui/utils";
import { useSyncExternalStore } from "react";
import { shortAge } from "@/lib/format";

const never = () => () => {};

/** Undefined (the reader's own zone) once mounted; the server renders UTC. */
export function useZone(): string | undefined {
  const local = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
  return local ? undefined : "UTC";
}

export function formatMoment(
  at: number,
  timeZone: string | undefined,
  style: "full" | "short" | "clock" | "day" = "short",
): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    ...(style === "clock"
      ? { hour: "2-digit", minute: "2-digit", second: "2-digit" }
      : style === "day"
        ? { day: "numeric", month: "short" }
        : {
            day: "numeric",
            month: "short",
            hour: "2-digit",
            minute: "2-digit",
            ...(style === "full" ? { year: "numeric", second: "2-digit" } : {}),
          }),
  }).format(at);
}

/** `4m`, `in 2h`; the absolute local moment on hover. */
export function Ago({
  at,
  every = 15_000,
  className,
}: {
  at: number | null;
  every?: number;
  className?: string;
}) {
  const now = useNow(every);
  const zone = useZone();
  if (at === null)
    return <span className={cn("text-muted-foreground", className)}>—</span>;
  return (
    <time
      dateTime={new Date(at).toISOString()}
      title={formatMoment(at, zone, "full")}
      suppressHydrationWarning
      className={cn("whitespace-nowrap tabular-nums", className)}
    >
      {shortAge(at, now)}
    </time>
  );
}

export function Moment({
  at,
  style = "short",
  className,
}: {
  at: number | null;
  style?: "full" | "short" | "clock" | "day";
  className?: string;
}) {
  const zone = useZone();
  if (at === null)
    return <span className={cn("text-muted-foreground", className)}>—</span>;
  return (
    <time
      dateTime={new Date(at).toISOString()}
      className={cn("whitespace-nowrap tabular-nums", className)}
    >
      {formatMoment(at, zone, style)}
    </time>
  );
}
