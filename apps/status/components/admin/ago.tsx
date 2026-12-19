"use client";

import { useNow } from "@repo/console/use-now";
import { cn } from "@repo/ui/utils";
import { shortAge } from "@/lib/admin-rows";

const absolute = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZoneName: "short",
});

/** A relative time (`4m`, `in 2h`) with the absolute UTC moment on hover. */
export function Ago({
  value,
  suffix = false,
  className,
}: {
  value: string | null;
  /** `4m ago` rather than `4m`. */
  suffix?: boolean;
  className?: string;
}) {
  const now = useNow();
  if (!value || Number.isNaN(Date.parse(value)))
    return <span className={cn("text-muted-foreground", className)}>—</span>;
  const age = shortAge(value, now);
  const text =
    suffix && age !== "now" && !age.startsWith("in ") && /\d[mhdw]$/.test(age)
      ? `${age} ago`
      : age;
  return (
    <time
      dateTime={value}
      title={absolute.format(Date.parse(value))}
      suppressHydrationWarning
      className={cn("whitespace-nowrap tabular-nums", className)}
    >
      {text}
    </time>
  );
}

/** An absolute UTC moment, for scheduled things. */
export function Moment({
  value,
  className,
}: {
  value: string | null;
  className?: string;
}) {
  if (!value || Number.isNaN(Date.parse(value)))
    return <span className={cn("text-muted-foreground", className)}>—</span>;
  return (
    <time
      dateTime={value}
      className={cn("whitespace-nowrap tabular-nums", className)}
    >
      {new Intl.DateTimeFormat("en-GB", {
        timeZone: "UTC",
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      }).format(Date.parse(value))}{" "}
      UTC
    </time>
  );
}
