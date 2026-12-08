import { cn } from "@repo/ui/utils";
import type { LucideIcon } from "lucide-react";
import type { CSSProperties } from "react";
import type { SimpleIcon } from "simple-icons";
import { brandFills } from "@/lib/console/brand-color";

export type MarkSize = "xs" | "sm" | "md" | "lg" | "xl";

const GLYPH_SIZE: Record<MarkSize, string> = {
  xs: "size-3",
  sm: "size-3.5",
  md: "size-4",
  lg: "size-5",
  xl: "size-7",
};

const TILE_SIZE: Record<MarkSize, string> = {
  xs: "size-5 rounded-[5px]",
  sm: "size-6 rounded-md",
  md: "size-8 rounded-md",
  lg: "size-10 rounded-lg",
  xl: "size-14 rounded-xl",
};

const TILE_GLYPH: Record<MarkSize, string> = {
  xs: "size-3",
  sm: "size-3.5",
  md: "size-4",
  lg: "size-5",
  xl: "size-7",
};

/** What a mark draws: a brand path from simple-icons, or a neutral lucide icon. */
export type MarkSource =
  | {
      kind: "brand";
      icon: SimpleIcon;
      /** Outline in the fill colour, in viewBox units, for hairline marks. */
      weight?: number;
    }
  | { kind: "neutral"; icon: LucideIcon };

export interface MarkProps {
  size?: MarkSize;
  /** A framed square for heroes and choosers, instead of the bare glyph. */
  tile?: boolean;
  /** Accessible name; the mark is decorative when absent. */
  label?: string;
  className?: string;
}

function Glyph({
  source,
  className,
  label,
}: {
  source: MarkSource;
  className: string;
  label?: string;
}) {
  const a11y = label
    ? { role: "img" as const, "aria-label": label }
    : { "aria-hidden": true as const };
  if (source.kind === "neutral") {
    const Icon = source.icon;
    return (
      <Icon
        {...a11y}
        strokeWidth={1.75}
        className={cn("shrink-0 text-muted-foreground", className)}
      />
    );
  }
  const fills = brandFills(source.icon.hex);
  const style:
    | (CSSProperties & Record<"--mark-light" | "--mark-dark", string>)
    | undefined = fills
    ? { "--mark-light": fills.light, "--mark-dark": fills.dark }
    : undefined;
  return (
    <svg
      {...a11y}
      viewBox="0 0 24 24"
      style={style}
      strokeWidth={source.weight}
      strokeLinejoin="round"
      className={cn(
        "shrink-0",
        source.weight !== undefined &&
          (fills
            ? "stroke-(--mark-light) dark:stroke-(--mark-dark)"
            : "stroke-current"),
        fills ? "fill-(--mark-light) dark:fill-(--mark-dark)" : "fill-current",
        className,
      )}
    >
      {label ? <title>{label}</title> : null}
      <path d={source.icon.path} />
    </svg>
  );
}

/** The shared body of `FrameworkMark` and `ServiceMark`. */
export function Mark({
  source,
  size = "md",
  tile = false,
  label,
  className,
}: MarkProps & { source: MarkSource }) {
  if (!tile) {
    return (
      <Glyph
        source={source}
        label={label}
        className={cn(GLYPH_SIZE[size], className)}
      />
    );
  }
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center bg-surface text-accent-strong ring-1 ring-border/80 ring-inset dark:bg-surface/70",
        TILE_SIZE[size],
        className,
      )}
    >
      <Glyph source={source} label={label} className={TILE_GLYPH[size]} />
    </span>
  );
}
