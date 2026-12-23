import { cn } from "@repo/ui/utils";

/**
 * The console's row, with its hairline drawn inside: the shared one hovers
 * eight pixels past the text, and a divider on it would stick out as far.
 */
export const TR =
  "relative -mx-2 px-2 transition-colors hover:bg-surface/60 has-[a:focus-visible]:bg-surface/70";

export const row = (columns: string, ...classes: (string | false)[]) =>
  cn(
    "grid items-center gap-x-4 border-b border-border/60",
    columns,
    ...classes,
  );

export const head = (columns: string) =>
  cn("grid h-8 items-center gap-x-4 border-b", columns);
