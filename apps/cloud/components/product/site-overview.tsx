"use client";

import type { DeploymentFeedItem, SiteResource } from "@repo/schemas/platform";
import { Section, SectionLabel } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { Stat, StatGroup } from "@repo/ui/stat";
import { cn } from "@repo/ui/utils";
import {
  ArrowRight,
  GitBranch,
  GitCommitHorizontal,
  Pause,
} from "lucide-react";
import Link from "next/link";
import { CopyInline } from "@/components/console/code-block";
import { DeploymentDot } from "@/components/console/deployment-list";
import { useNow } from "@/components/console/use-now";
import { FrameworkMark, frameworkLabel, ServiceMark } from "@/components/marks";
import { useChildren } from "@/components/resource/child-list";
import { useResourceReferences } from "@/components/resource/references";
import {
  branchOf,
  deploymentDuration,
  deploymentTone,
  isOpenDeployment,
  shortSha,
} from "@/lib/console/feeds";
import { shortAge, shortDuration } from "@/lib/console/format";
import { deploymentHref, resourceTabHref } from "@/lib/console/routes";
import {
  commitTitle,
  type SiteHost,
  summarizeSite,
  visitUrl,
} from "@/lib/console/site-summary";
import { siteDeploymentsQuery, siteKey } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { LinkedResources } from "./linked";
import { ShotThumb, SiteShot } from "./screenshot";
import { SiteActions } from "./site-actions";

const RECENT = 6;
const HOSTS_SHOWN = 3;

const TONE_TEXT = {
  good: "text-status-good",
  critical: "text-status-critical",
  busy: "text-status-warning",
  muted: "text-muted-foreground",
} as const;

function Label({ children }: { children: React.ReactNode }) {
  return (
    <dt className="text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
      {children}
    </dt>
  );
}

function Hosts({
  primary,
  hosts,
}: {
  primary: string | null;
  hosts: SiteHost[];
}) {
  if (!primary) return <dd className="text-[13px] text-muted-foreground">—</dd>;
  const extra = hosts.length - HOSTS_SHOWN;
  return (
    <dd className="flex min-w-0 flex-col gap-1">
      <a
        href={visitUrl(primary)}
        target="_blank"
        rel="noreferrer"
        className="min-w-0 truncate text-[15px] font-medium text-accent-strong decoration-accent decoration-2 underline-offset-4 hover:underline"
      >
        {primary}
      </a>
      {hosts.slice(0, HOSTS_SHOWN).map((host) => (
        <span
          key={host.hostname}
          className="flex min-w-0 items-center gap-1.5 font-mono text-xs text-muted-foreground"
        >
          <a
            href={visitUrl(host.hostname)}
            target="_blank"
            rel="noreferrer"
            className="min-w-0 truncate hover:text-accent-strong"
          >
            {host.hostname}
          </a>
          {host.redirectTo ? (
            <span className="shrink-0 truncate">→ {host.redirectTo}</span>
          ) : null}
          {host.status && host.status !== "active" ? (
            <span
              className={cn(
                "shrink-0 font-sans",
                host.status === "failed"
                  ? "text-status-critical"
                  : "text-status-warning",
              )}
            >
              {host.status}
            </span>
          ) : null}
        </span>
      ))}
      {extra > 0 ? (
        <span className="text-xs text-muted-foreground">+{extra} more</span>
      ) : null}
    </dd>
  );
}

function StatusLine({
  site,
  production,
  now,
}: {
  site: SiteResource;
  production: DeploymentFeedItem | null;
  now: number;
}) {
  if (site.properties.pausedAt) {
    return (
      <dd className="inline-flex items-center gap-1.5 text-[13px] text-status-warning">
        <Pause aria-hidden className="size-3.5" />
        Paused
        <span className="text-xs text-muted-foreground">
          {shortAge(site.properties.pausedAt, now)}
        </span>
      </dd>
    );
  }
  if (!production) {
    return <dd className="text-[13px] text-muted-foreground">No production</dd>;
  }
  return (
    <dd className="inline-flex items-center gap-2 text-[13px]">
      <span className="relative flex size-2">
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-status-good/50 [animation-duration:2.4s] motion-reduce:animate-none" />
        <span className="relative inline-flex size-2 rounded-full bg-status-good" />
      </span>
      <span className="font-medium text-accent-strong">Ready</span>
      <span className="text-xs text-muted-foreground tabular-nums">
        {shortAge(production.readyAt ?? production.createdAt, now)}
      </span>
    </dd>
  );
}

function Source({
  site,
  production,
}: {
  site: SiteResource;
  production: DeploymentFeedItem | null;
}) {
  const repo = site.properties.repository;
  const title = commitTitle(production?.gitMessage);
  return (
    <dd className="flex min-w-0 flex-col gap-1 text-[13px]">
      <span className="flex min-w-0 items-center gap-1.5 text-foreground">
        <ServiceMark
          service="github"
          size="sm"
          className="text-accent-strong"
        />
        <a
          href={`https://github.com/${repo.owner}/${repo.name}`}
          target="_blank"
          rel="noreferrer"
          className="min-w-0 truncate hover:text-accent-strong"
        >
          {repo.owner}/{repo.name}
        </a>
        <GitBranch
          aria-hidden
          className="ml-1 size-3.5 shrink-0 text-muted-foreground"
        />
        <span className="truncate font-mono text-xs">
          {production ? branchOf(production.gitRef) : repo.productionBranch}
        </span>
      </span>
      {production ? (
        <span className="flex min-w-0 items-center gap-1.5">
          <GitCommitHorizontal
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <CopyInline
            value={production.gitSha}
            label="Copy commit"
            className="shrink-0 font-mono text-xs text-foreground"
          >
            {shortSha(production.gitSha)}
          </CopyInline>
          <span className="min-w-0 truncate text-muted-foreground">
            {title ?? "—"}
          </span>
        </span>
      ) : null}
    </dd>
  );
}

function InFlight({
  siteId,
  item,
}: {
  siteId: string;
  item: DeploymentFeedItem;
}) {
  const now = useNow(1_000);
  const elapsed = deploymentDuration(item, now);
  return (
    <Link
      href={deploymentHref(siteId, item.id) ?? "#"}
      className="group/flight flex min-w-0 items-center gap-2.5 border-l-2 border-status-warning py-1 pl-3 text-[13px] animate-in fade-in-0 slide-in-from-left-1 duration-300 motion-reduce:animate-none"
    >
      <DeploymentDot status={item.status} />
      <span className="font-medium text-accent-strong capitalize">
        {item.status}
      </span>
      <span className="font-mono text-xs text-foreground">
        {shortSha(item.gitSha)}
      </span>
      <span className="min-w-0 truncate text-muted-foreground">
        {commitTitle(item.gitMessage) ?? branchOf(item.gitRef)}
      </span>
      <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
        {elapsed === null ? "" : shortDuration(elapsed)}
      </span>
      <ArrowRight
        aria-hidden
        className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover/flight:translate-x-0.5"
      />
    </Link>
  );
}

function RecentDeployments({
  site,
  items,
  loading,
}: {
  site: SiteResource;
  items: readonly DeploymentFeedItem[];
  loading: boolean;
}) {
  const now = useNow(10_000);
  const all = resourceTabHref(site.id, "deployments");
  return (
    <Section
      title="Deployments"
      count={loading ? undefined : items.length}
      actions={
        all && items.length > RECENT ? (
          <Link
            href={all}
            className="text-xs text-muted-foreground hover:text-accent-strong"
          >
            All
          </Link>
        ) : null
      }
    >
      {loading ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} className="h-11" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <p className="text-xs text-muted-foreground">—</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border/60">
          {items.slice(0, RECENT).map((item) => {
            const tone = deploymentTone(item.status);
            const duration = deploymentDuration(item, now);
            return (
              <li
                key={item.id}
                className="relative -mx-2 px-2 transition-colors hover:bg-surface/60"
              >
                <div className="grid min-h-14 grid-cols-[4.5rem_minmax(0,1fr)_auto] items-center gap-x-4 py-2 md:grid-cols-[4.5rem_minmax(0,1fr)_8rem_4rem_3rem]">
                  <ShotThumb
                    siteId={site.id}
                    deploymentId={item.id}
                    captured={item.screenshot}
                    framework={site.properties.framework}
                    className="w-[4.5rem]"
                  />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex min-w-0 items-baseline gap-2">
                      <Link
                        href={deploymentHref(site.id, item.id) ?? "#"}
                        className="shrink-0 font-mono text-xs text-accent-strong after:absolute after:inset-0 focus-visible:outline-none"
                      >
                        {shortSha(item.gitSha)}
                      </Link>
                      <span className="min-w-0 truncate text-[13px] text-foreground">
                        {commitTitle(item.gitMessage) ?? "—"}
                      </span>
                    </span>
                    <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                      <DeploymentDot status={item.status} />
                      <span className={TONE_TEXT[tone]}>{item.status}</span>
                      <span className="text-border">·</span>
                      <span>{item.kind}</span>
                      <span className="font-mono md:hidden">
                        {branchOf(item.gitRef)}
                      </span>
                    </span>
                  </span>
                  <span className="hidden min-w-0 items-center gap-1 font-mono text-xs text-muted-foreground md:flex">
                    <GitBranch aria-hidden className="size-3 shrink-0" />
                    <span className="truncate">{branchOf(item.gitRef)}</span>
                  </span>
                  <span className="hidden text-right text-xs tabular-nums text-muted-foreground md:block">
                    {isOpenDeployment(item.status)
                      ? "…"
                      : duration === null
                        ? "—"
                        : shortDuration(duration)}
                  </span>
                  <time
                    dateTime={item.createdAt}
                    title={new Date(item.createdAt).toLocaleString()}
                    className="text-right text-xs tabular-nums text-muted-foreground"
                  >
                    {shortAge(item.createdAt, now)}
                  </time>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

function memory(reservation: number, limit: number | null): string {
  return limit === null ? `${reservation}` : `${reservation}–${limit}`;
}

/** A site's Overview: the live site first, then what made it, then what it runs on. */
export function SiteOverview({ site }: { site: SiteResource }) {
  const now = useNow();
  const feed = useQuery(siteDeploymentsQuery, siteKey(site.group, site.name), {
    intervalMs: 10_000,
  });
  const domains = useChildren(site.id, site.group, "Deniz.Web/sites/domains");
  const { uses, loading: refsLoading } = useResourceReferences(site.id);
  const deployments = feed.data ?? [];
  const summary = summarizeSite(deployments, domains.items);
  const props = site.properties;
  const framework = props.framework;

  return (
    <div className="flex flex-col gap-12">
      <section
        aria-label="Production"
        className="grid items-start gap-x-10 gap-y-7 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]"
      >
        <SiteShot
          siteId={site.id}
          host={summary.primaryHost}
          framework={framework}
          captured={
            feed.data ? (summary.production?.screenshot ?? false) : null
          }
          href={summary.primaryHost ? visitUrl(summary.primaryHost) : null}
        />
        <div className="flex min-w-0 flex-col gap-6">
          {feed.loading ? (
            <div className="flex flex-col gap-5">
              {[0, 1, 2, 3].map((index) => (
                <div key={index} className="flex flex-col gap-2">
                  <Skeleton className="h-2.5 w-20" />
                  <Skeleton className="h-4 w-3/4" />
                </div>
              ))}
            </div>
          ) : (
            <dl className="grid min-w-0 gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-1">
              <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2 lg:col-span-1">
                <Label>Domains</Label>
                <Hosts primary={summary.primaryHost} hosts={summary.hosts} />
              </div>
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label>Status</Label>
                <StatusLine
                  site={site}
                  production={summary.production}
                  now={now}
                />
              </div>
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label>Framework</Label>
                <dd className="flex min-w-0 items-center gap-2 text-[13px] text-foreground">
                  <FrameworkMark
                    framework={framework}
                    size="md"
                    className="text-accent-strong"
                  />
                  <span className="truncate">{frameworkLabel(framework)}</span>
                  {props.runtime ? (
                    <span className="truncate font-mono text-xs text-muted-foreground">
                      {props.runtime}
                      {props.runtimeVersion ? ` ${props.runtimeVersion}` : ""}
                    </span>
                  ) : null}
                </dd>
              </div>
              <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2 lg:col-span-1">
                <Label>Source</Label>
                <Source site={site} production={summary.production} />
              </div>
            </dl>
          )}
          <SiteActions site={site} summary={summary} />
          {summary.inFlight ? (
            <InFlight siteId={site.id} item={summary.inFlight} />
          ) : null}
          {feed.error && !feed.data ? (
            <p role="alert" className="text-xs text-status-critical">
              {feed.error}
            </p>
          ) : null}
        </div>
      </section>

      <RecentDeployments
        site={site}
        items={deployments}
        loading={feed.loading}
      />

      <section className="flex flex-col gap-4">
        <SectionLabel>Runtime</SectionLabel>
        <StatGroup className="sm:grid-cols-[repeat(auto-fit,minmax(7rem,1fr))]">
          <Stat label="CPU" value={props.cpuLimit} hint="cores" />
          <Stat
            label="Memory"
            value={memory(props.memoryReservationMb, props.memoryLimitMb)}
            hint="MB"
          />
          <Stat
            label="Health"
            value={
              <span className="font-mono text-base break-all">
                {props.healthPath}
              </span>
            }
          />
          <Stat
            label="Deploys"
            value={props.autoDeploy ? "on push" : "manual"}
            hint={props.previewDeploys ? "previews on" : "previews off"}
            tone={props.autoDeploy ? "default" : "muted"}
          />
        </StatGroup>
      </section>

      <LinkedResources
        title="Uses"
        references={uses}
        direction="uses"
        loading={refsLoading}
      />
    </div>
  );
}
