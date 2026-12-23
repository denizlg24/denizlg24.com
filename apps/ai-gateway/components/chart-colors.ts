/** Outside the client chart file so server components can name a colour. */
export const SERIES = {
  a: "var(--series-1)",
  b: "var(--series-2)",
  c: "var(--series-3)",
  d: "var(--series-4)",
  error: "var(--status-critical)",
  warning: "var(--status-warning)",
  muted: "color-mix(in oklab, var(--muted-foreground) 45%, transparent)",
} as const;
