"use client";

import { cn } from "@repo/ui/utils";
import { LayoutGrid } from "lucide-react";
import { useState } from "react";
import { groupIconQuery, iconKey, siteIconQuery } from "@/lib/overview-queries";
import { ALL, iconIndexQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";

const ICON_INDEX_REFRESH_MS = 60_000;

const TILE = {
  sm: {
    box: "size-5 rounded-[3px]",
    pad: "p-[3px]",
    letter: "text-[11px]",
    glyph: "size-3",
  },
  md: {
    box: "size-6 rounded-sm",
    pad: "p-[3px]",
    letter: "text-[13px]",
    glyph: "size-3.5",
  },
  lg: {
    box: "size-9 rounded-md",
    pad: "p-1",
    letter: "text-lg",
    glyph: "size-5",
  },
} as const;

export type GroupIconSize = keyof typeof TILE;

/** The icon the index lists for the group, or null while unknown or when it has none. */
function useGroupIconSrc(group: string | null): string | null {
  const index = useQuery(iconIndexQuery, ALL, {
    intervalMs: ICON_INDEX_REFRESH_MS,
  });
  const entry =
    group === null
      ? undefined
      : index.data?.groups.find((candidate) => candidate.group === group);
  const icon = useQuery(
    groupIconQuery,
    entry ? iconKey(entry.group, entry.hash) : null,
  );
  return entry ? (icon.data ?? null) : null;
}

/**
 * A group's mark: the favicon of the site that speaks for it in a square
 * tile, or the monogram letter when the group has none or it fails to load.
 * `name` null is the all-groups mark.
 */
export function GroupIcon({
  name,
  size = "md",
  className,
}: {
  name: string | null;
  size?: GroupIconSize;
  className?: string;
}) {
  const src = useGroupIconSrc(name);
  const [failed, setFailed] = useState<string | null>(null);
  const tile = TILE[size];
  const shown = src !== null && failed !== src;
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden font-calistoga leading-none text-accent-strong uppercase",
        tile.box,
        tile.letter,
        shown ? cn("bg-white/90", tile.pad) : "bg-accent/45 dark:bg-accent/25",
        className,
      )}
    >
      {shown ? (
        <img
          src={src}
          alt=""
          onError={() => setFailed(src)}
          className="size-full object-contain"
        />
      ) : name ? (
        name.charAt(0)
      ) : (
        <LayoutGrid className={tile.glyph} />
      )}
    </span>
  );
}

/** A site's favicon beside its name; renders nothing when it has none. */
export function SiteFavicon({
  group,
  siteId,
  name,
  className,
}: {
  group: string;
  siteId: string;
  name: string;
  className?: string;
}) {
  const index = useQuery(iconIndexQuery, ALL, {
    intervalMs: ICON_INDEX_REFRESH_MS,
  });
  const entry = index.data?.sites.find(
    (candidate) => candidate.group === group && candidate.site === name,
  );
  const icon = useQuery(
    siteIconQuery,
    entry ? iconKey(siteId, entry.hash) : null,
  );
  const [failed, setFailed] = useState<string | null>(null);
  const src = entry ? (icon.data ?? null) : null;
  if (src === null || failed === src) return null;
  return (
    <img
      src={src}
      alt=""
      aria-hidden
      onError={() => setFailed(src)}
      className={cn("size-4 shrink-0 object-contain", className)}
    />
  );
}
