"use client";

import { cn } from "@repo/ui/utils";
import { useState } from "react";
import { FrameworkMark, type MarkSize } from "@/components/marks";
import {
  deploymentScreenshotQuery,
  deploymentShotKey,
  siteScreenshotQuery,
} from "@/lib/overview-queries";
import { useQuery } from "@/lib/platform-store";

/** A faint dot grid in the border token, so an empty frame reads as a canvas, not a gap. */
const DOT_GRID =
  "bg-[radial-gradient(var(--color-border)_1px,transparent_1.2px)] [background-size:14px_14px] dark:bg-[radial-gradient(color-mix(in_oklab,var(--color-border)_80%,transparent)_1px,transparent_1.2px)]";

function BrowserBar({
  host,
  compact,
}: {
  host: string | null;
  compact?: boolean;
}) {
  return (
    <div
      className={cn(
        "absolute inset-x-0 top-0 z-10 flex items-center gap-1.5 border-b border-border/60 bg-background/80 backdrop-blur-sm dark:bg-background/40",
        compact ? "h-5 px-2" : "h-7 px-3",
      )}
    >
      <span
        className={cn(
          "rounded-full bg-border",
          compact ? "size-1.5" : "size-2",
        )}
      />
      <span
        className={cn(
          "rounded-full bg-border",
          compact ? "size-1.5" : "size-2",
        )}
      />
      <span
        className={cn(
          "rounded-full bg-border",
          compact ? "size-1.5" : "size-2",
        )}
      />
      {compact ? null : (
        <span className="ml-3 min-w-0 truncate font-mono text-[11px] text-muted-foreground">
          {host ?? "—"}
        </span>
      )}
    </div>
  );
}

/** The capture fades in over the placeholder; the placeholder is what shows without one. */
function Capture({
  src,
  alt,
  framework,
  markSize,
  caption,
}: {
  src: string | null;
  alt: string;
  framework: string | null;
  /** Null leaves the frame empty where the row already shows the mark. */
  markSize: MarkSize | null;
  /** Under the mark when there is no capture: the host, usually. */
  caption?: string | null;
}) {
  const [loaded, setLoaded] = useState<string | null>(null);
  const shown = src !== null && loaded === src;
  const large = markSize === "lg" || markSize === "xl";
  return (
    <>
      <div
        aria-hidden={shown}
        className={cn(
          "absolute inset-0 flex flex-col items-center justify-center gap-3 transition-opacity duration-500 motion-reduce:transition-none",
          large && DOT_GRID,
          shown && "opacity-0",
        )}
      >
        {markSize ? (
          <FrameworkMark
            framework={framework}
            tile
            size={markSize}
            className="bg-background text-accent-strong dark:bg-surface"
          />
        ) : null}
        {caption ? (
          <span
            className={cn(
              "max-w-[85%] truncate rounded-sm bg-background/90 px-1.5 py-0.5 font-mono text-muted-foreground dark:bg-background/60",
              large ? "text-xs" : "text-[11px]",
            )}
          >
            {caption}
          </span>
        ) : null}
      </div>
      {src ? (
        <img
          src={src}
          alt={alt}
          onLoad={() => setLoaded(src)}
          className={cn(
            "absolute inset-0 size-full object-cover object-top transition-opacity duration-500 ease-out motion-reduce:transition-none",
            shown ? "opacity-100" : "opacity-0",
          )}
        />
      ) : null}
    </>
  );
}

/**
 * A site's current production capture in a browser frame, with the host in
 * the address bar. Without a capture, the framework mark and host sit in the
 * frame. `captured` comes from the deployment feed: nothing is fetched until
 * it says a capture exists, so a site without one never asks for it.
 */
export function SiteShot({
  siteId,
  host,
  framework,
  captured,
  href,
  className,
}: {
  siteId: string;
  host: string | null;
  framework: string | null;
  /** Null while the feed is still loading. */
  captured: boolean | null;
  /** Makes the whole frame a link (the live site). */
  href?: string | null;
  className?: string;
}) {
  const shot = useQuery(siteScreenshotQuery, captured ? siteId : null);
  const src = captured ? (shot.data ?? null) : null;
  const pending = captured === null || (captured && shot.loading);
  const body = (
    <>
      <BrowserBar host={host} />
      <div className="absolute inset-x-0 top-7 bottom-0 overflow-hidden">
        {pending ? (
          <div className="absolute inset-0 animate-pulse bg-surface/60 motion-reduce:animate-none" />
        ) : (
          <Capture
            src={src}
            alt={host ? `${host} screenshot` : "Screenshot"}
            framework={framework}
            markSize="xl"
            caption={host}
          />
        )}
      </div>
    </>
  );
  const frame = cn(
    "group/shot relative block aspect-[16/10] w-full overflow-hidden rounded-lg bg-surface/50 ring-1 ring-border/80 dark:bg-surface/40",
    className,
  );
  return href ? (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      aria-label={host ? `Open ${host}` : "Open site"}
      className={cn(
        frame,
        "transition-[box-shadow,transform] duration-200 hover:ring-accent-strong/40 focus-visible:ring-2 focus-visible:ring-accent-strong focus-visible:outline-none",
      )}
    >
      {body}
    </a>
  ) : (
    <div className={frame}>{body}</div>
  );
}

/**
 * A capture for rows and cards: one deployment's, or the site's current one.
 * `chrome` draws a small browser bar, for cards large enough to carry it.
 */
export function ShotThumb({
  siteId,
  deploymentId,
  captured,
  framework,
  markSize = "xs",
  caption,
  chrome = false,
  className,
}: {
  siteId: string;
  /** Null shows the site's current production capture. */
  deploymentId: string | null;
  /** The feed says a capture exists; without it nothing is fetched. */
  captured: boolean;
  framework: string | null;
  markSize?: MarkSize | null;
  caption?: string | null;
  chrome?: boolean;
  className?: string;
}) {
  const deploymentShot = useQuery(
    deploymentScreenshotQuery,
    deploymentId !== null && captured
      ? deploymentShotKey(siteId, deploymentId)
      : null,
  );
  const siteShot = useQuery(
    siteScreenshotQuery,
    deploymentId === null && captured ? siteId : null,
  );
  const src =
    (deploymentId === null ? siteShot.data : deploymentShot.data) ?? null;
  return (
    <span
      className={cn(
        "relative block aspect-[16/10] shrink-0 overflow-hidden rounded-[5px] bg-surface/60 ring-1 ring-border/70",
        className,
      )}
    >
      {chrome ? <BrowserBar host={null} compact /> : null}
      <span
        className={cn(
          "absolute inset-x-0 bottom-0",
          chrome ? "top-5" : "top-0",
        )}
      >
        <Capture
          src={src}
          alt=""
          framework={framework}
          markSize={markSize}
          caption={caption}
        />
      </span>
    </span>
  );
}
