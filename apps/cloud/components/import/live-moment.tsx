"use client";

import { isApiError } from "@repo/cloud-ui/api-error";
import type { Deployment } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { ExternalLink, Globe, ScrollText, Settings2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { FrameworkMark, frameworkOf } from "@/components/marks";
import { shortDuration } from "@/lib/console/format";
import { resourceHref, resourceTabHref } from "@/lib/console/routes";
import { resourceQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { screenshots } from "@/lib/product-api";

const SCREENSHOT_POLL_MS = 3_000;
/** Capture runs after healthy and takes up to 30 s; give it a little more. */
const SCREENSHOT_TRIES = 15;

/**
 * The deployment's capture as an object URL: polled while the API answers 404
 * (not captured yet), abandoned on any other failure or after the tries run
 * out. Null until there is something to show.
 */
function useScreenshot(siteId: string, deploymentId: string): string | null {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const attempt = async (tries: number) => {
      try {
        const blob = await screenshots.deployment(siteId, deploymentId);
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      } catch (error) {
        if (cancelled) return;
        const pending = isApiError(error) && error.status === 404;
        if (pending && tries > 1) {
          timer = setTimeout(() => void attempt(tries - 1), SCREENSHOT_POLL_MS);
        }
      }
    };
    void attempt(SCREENSHOT_TRIES);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [siteId, deploymentId]);
  return src;
}

function Shot({
  src,
  framework,
  host,
}: {
  src: string | null;
  framework: string | null;
  host: string;
}) {
  const [loaded, setLoaded] = useState(false);
  return (
    <div className="relative aspect-[16/10] w-full overflow-hidden rounded-lg bg-surface ring-1 ring-border/80 dark:bg-surface/60">
      <div className="absolute inset-x-0 top-0 flex h-6 items-center gap-1.5 border-b border-border/60 px-2.5">
        <span className="size-1.5 rounded-full bg-border" />
        <span className="size-1.5 rounded-full bg-border" />
        <span className="size-1.5 rounded-full bg-border" />
        <span className="ml-2 min-w-0 truncate font-mono text-[10px] text-muted-foreground">
          {host}
        </span>
      </div>
      <div className="absolute inset-x-0 top-6 bottom-0 flex items-center justify-center">
        <div
          className={cn(
            "flex flex-col items-center gap-3 transition-opacity duration-500",
            loaded && "opacity-0",
          )}
        >
          <FrameworkMark
            framework={framework}
            tile
            size="xl"
            className="text-accent-strong"
          />
        </div>
        {src ? (
          <img
            src={src}
            alt={`${host} screenshot`}
            onLoad={() => setLoaded(true)}
            className={cn(
              "absolute inset-0 size-full object-cover object-top transition-[opacity,filter] duration-700 ease-out motion-reduce:transition-none",
              loaded ? "opacity-100 blur-0" : "opacity-0 blur-sm",
            )}
          />
        ) : null}
      </div>
    </div>
  );
}

/**
 * The end of an import: once the first deployment is ready, its capture, its
 * URL and the next things to do. Shown on the deployment page under `?import=1`.
 */
export function LiveMoment({
  deployment,
  siteId,
}: {
  deployment: Deployment;
  siteId: string;
}) {
  const site = useQuery(resourceQuery, siteId);
  const framework = site.data ? frameworkOf(site.data.data) : null;
  const src = useScreenshot(siteId, deployment.id);
  const host = deployment.url.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const took = deployment.buildDurationMs;
  return (
    <section
      aria-label="Live"
      className="grid items-center gap-x-10 gap-y-6 animate-in fade-in-0 slide-in-from-bottom-2 duration-500 ease-out motion-reduce:animate-none md:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]"
    >
      <Shot src={src} framework={framework} host={host} />
      <div className="flex min-w-0 flex-col gap-5">
        <div className="flex flex-col gap-2">
          <span className="inline-flex items-center gap-2 text-[11px] font-medium tracking-[0.08em] text-status-good uppercase">
            <span className="relative flex size-2">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-status-good/60 motion-reduce:animate-none" />
              <span className="relative inline-flex size-2 rounded-full bg-status-good" />
            </span>
            Live
          </span>
          <a
            href={deployment.url}
            target="_blank"
            rel="noreferrer"
            className="min-w-0 font-calistoga text-2xl leading-tight break-all text-accent-strong decoration-accent decoration-2 underline-offset-4 hover:underline md:text-3xl"
          >
            {host}
          </a>
          <p className="text-xs text-muted-foreground tabular-nums">
            {deployment.kind}
            {took !== null ? ` · built in ${shortDuration(took)}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild>
            <a href={deployment.url} target="_blank" rel="noreferrer">
              Visit
              <ExternalLink />
            </a>
          </Button>
          <Button asChild variant="outline">
            <Link href={resourceTabHref(siteId, "domains") ?? "#"}>
              <Globe />
              Add domain
            </Link>
          </Button>
          <Button asChild variant="ghost">
            <Link href={`${resourceTabHref(siteId, "logs") ?? "#"}`}>
              <ScrollText />
              Logs
            </Link>
          </Button>
          <Button asChild variant="ghost">
            <Link href={resourceHref(siteId) ?? "#"}>
              <Settings2 />
              Site
            </Link>
          </Button>
        </div>
      </div>
    </section>
  );
}
