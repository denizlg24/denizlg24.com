"use client";

import { formatGroupId, type Resource } from "@repo/schemas/platform";
import { Section } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { ArrowRight, GitBranch, Pause } from "lucide-react";
import Link from "next/link";
import {
  ActivityList,
  ActivitySkeleton,
} from "@/components/console/activity-list";
import { DeploymentDot } from "@/components/console/deployment-list";
import { StateDot } from "@/components/console/glyphs";
import { SiteFavicon } from "@/components/console/group-icon";
import { ConsolePage, LoadFailure } from "@/components/console/page";
import { useNow } from "@/components/console/use-now";
import { FrameworkMark, ResourceMark } from "@/components/marks";
import { branchOf, deploymentTone, shortSha } from "@/lib/console/feeds";
import { shortAge } from "@/lib/console/format";
import {
  type SiteCard,
  serviceResources,
  siteCards,
} from "@/lib/console/group-dashboard";
import { TYPE_LABEL } from "@/lib/console/kinds";
import { resourceFacts } from "@/lib/console/resource-facts";
import { deploymentHref, groupHref, resourceHref } from "@/lib/console/routes";
import { commitTitle } from "@/lib/console/site-summary";
import { groupDeploymentsQuery } from "@/lib/overview-queries";
import {
  childrenKey,
  childrenQuery,
  groupActivityQuery,
  groupContentsQuery,
  groupQuery,
} from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { ShotThumb } from "./screenshot";

const RECENT_DEPLOYMENTS = 8;
const RECENT_ACTIVITY = 8;

const TONE_TEXT = {
  good: "text-muted-foreground",
  critical: "text-status-critical",
  busy: "text-status-warning",
  muted: "text-muted-foreground",
} as const;

function SiteTile({ card, now }: { card: SiteCard; now: number }) {
  const { site, summary } = card;
  const latest = summary.latest;
  const production = summary.production;
  const shown = production ?? latest;
  const href = resourceHref(site.id) ?? "#";
  return (
    <li>
      <Link
        href={href}
        className="group/tile flex h-full flex-col overflow-hidden rounded-lg ring-1 ring-border/80 transition-[box-shadow,background-color] duration-200 ring-inset hover:bg-surface/40 hover:ring-accent-strong/30 focus-visible:ring-2 focus-visible:ring-accent-strong focus-visible:outline-none"
      >
        <span className="relative block border-b border-border/60">
          <ShotThumb
            siteId={site.id}
            deploymentId={production?.id ?? null}
            captured={production?.screenshot ?? false}
            framework={site.properties.framework}
            markSize="xl"
            caption={summary.primaryHost}
            chrome
            className="w-full rounded-none ring-0"
          />
          {site.properties.pausedAt ? (
            <span className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-sm bg-background/90 px-1.5 py-0.5 text-[11px] text-status-warning">
              <Pause aria-hidden className="size-3" />
              paused
            </span>
          ) : null}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1.5 px-3.5 py-3">
          <span className="flex min-w-0 items-center gap-2">
            <FrameworkMark
              framework={site.properties.framework}
              size="md"
              className="text-accent-strong"
            />
            <span className="min-w-0 truncate text-sm font-medium text-accent-strong">
              {site.name}
            </span>
            <SiteFavicon group={site.group} siteId={site.id} name={site.name} />
            {latest ? (
              <span className="ml-auto shrink-0">
                <DeploymentDot status={latest.status} />
              </span>
            ) : null}
          </span>
          <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
            {summary.primaryHost ?? "—"}
          </span>
          {shown ? (
            <span className="mt-auto flex min-w-0 items-center gap-1.5 pt-1 text-xs text-muted-foreground">
              <GitBranch aria-hidden className="size-3 shrink-0" />
              <span className="shrink-0 font-mono">
                {branchOf(shown.gitRef)}
              </span>
              <span className="min-w-0 truncate text-foreground">
                {commitTitle(shown.gitMessage) ?? shortSha(shown.gitSha)}
              </span>
              <span className="ml-auto shrink-0 tabular-nums">
                {shortAge(shown.createdAt, now)}
              </span>
            </span>
          ) : (
            <span className="mt-auto pt-1 text-xs text-muted-foreground">
              No deployments
            </span>
          )}
        </span>
      </Link>
    </li>
  );
}

function ServiceTile({ resource }: { resource: Resource }) {
  const fact = resourceFacts(resource)[0];
  return (
    <li>
      <Link
        href={resourceHref(resource.id) ?? "#"}
        className="flex min-w-0 items-center gap-3 rounded-md px-2.5 py-2 ring-1 ring-border/70 transition-colors ring-inset hover:bg-surface/60 hover:ring-border focus-visible:ring-2 focus-visible:ring-accent-strong focus-visible:outline-none"
      >
        <ResourceMark type={resource.type} tile size="md" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[13px] font-medium text-accent-strong">
              {resource.name}
            </span>
            {resource.provisioningState !== "Succeeded" ? (
              <StateDot state={resource.provisioningState} />
            ) : null}
          </span>
          <span className="truncate text-[11px] text-muted-foreground">
            {TYPE_LABEL[resource.type]}
            {fact && !fact.muted ? (
              <span className="font-mono"> · {fact.value}</span>
            ) : null}
          </span>
        </span>
      </Link>
    </li>
  );
}

function DashboardSkeleton() {
  return (
    <ConsolePage className="gap-10">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {[0, 1, 2].map((index) => (
          <div key={index} className="flex flex-col gap-3">
            <Skeleton className="aspect-[16/10] w-full" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        ))}
      </div>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <Skeleton key={index} className="h-12" />
        ))}
      </div>
    </ConsolePage>
  );
}

/**
 * A group as a project: its sites with their live captures, the data and
 * services they run on, what shipped and what changed. The dense list with
 * the dependency lanes is the Resources tab.
 */
export function GroupDashboard({ group }: { group: string }) {
  const now = useNow(30_000);
  const detail = useQuery(groupQuery, group);
  const contents = useQuery(groupContentsQuery, group, { intervalMs: 30_000 });
  const deployments = useQuery(groupDeploymentsQuery, group, {
    intervalMs: 15_000,
  });
  const domains = useQuery(
    childrenQuery,
    childrenKey(group, "Deniz.Web/sites/domains"),
  );
  const activity = useQuery(groupActivityQuery, group, { intervalMs: 30_000 });

  if (detail.status === 404) {
    return (
      <ConsolePage>
        <p className="font-mono text-xs text-muted-foreground">
          {formatGroupId(group)} · Not found
        </p>
      </ConsolePage>
    );
  }
  if (!contents.data) {
    if (contents.error) {
      return (
        <ConsolePage>
          <LoadFailure
            error={contents.error}
            unreachable={contents.unreachable}
            onRetry={() => void contents.reload()}
          />
        </ConsolePage>
      );
    }
    return <DashboardSkeleton />;
  }

  const resources = contents.data.resources;
  const feed = deployments.data ?? [];
  const cards = siteCards(resources, feed, domains.data ?? []);
  const services = serviceResources(resources);
  const recent = feed.slice(0, RECENT_DEPLOYMENTS);

  return (
    <ConsolePage className="gap-12">
      {cards.length > 0 ? (
        <Section title="Sites" count={cards.length}>
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {cards.map((card) => (
              <SiteTile key={card.site.id} card={card} now={now} />
            ))}
          </ul>
        </Section>
      ) : null}

      {services.length > 0 ? (
        <Section title="Resources" count={services.length}>
          <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {services.map((resource) => (
              <ServiceTile key={resource.id} resource={resource} />
            ))}
          </ul>
        </Section>
      ) : null}

      {resources.length === 0 ? (
        <p className="text-xs text-muted-foreground">—</p>
      ) : null}

      <div className="grid gap-x-12 gap-y-12 lg:grid-cols-2">
        {cards.length > 0 ? (
          <Section
            title="Deployments"
            count={deployments.data ? feed.length : undefined}
            actions={
              <Link
                href={`/deployments?group=${encodeURIComponent(group)}`}
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-accent-strong"
              >
                All
                <ArrowRight aria-hidden className="size-3" />
              </Link>
            }
          >
            {!deployments.data ? (
              <div className="flex flex-col gap-2">
                {[0, 1, 2, 3].map((index) => (
                  <Skeleton key={index} className="h-9" />
                ))}
              </div>
            ) : recent.length === 0 ? (
              <p className="text-xs text-muted-foreground">—</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border/60">
                {recent.map((item) => {
                  const site = resources.find((r) => r.id === item.siteId);
                  return (
                    <li
                      key={item.id}
                      className="relative -mx-2 px-2 transition-colors hover:bg-surface/60"
                    >
                      <div className="grid min-h-12 grid-cols-[3.5rem_minmax(0,1fr)_auto] items-center gap-x-3 py-1.5">
                        <ShotThumb
                          siteId={item.siteId}
                          deploymentId={item.id}
                          captured={item.screenshot}
                          framework={
                            site?.type === "Deniz.Web/sites"
                              ? site.properties.framework
                              : null
                          }
                          className="w-14"
                        />
                        <span className="flex min-w-0 flex-col">
                          <span className="flex min-w-0 items-baseline gap-2">
                            <Link
                              href={deploymentHref(item.siteId, item.id) ?? "#"}
                              className="shrink-0 text-[13px] font-medium text-accent-strong after:absolute after:inset-0 focus-visible:outline-none"
                            >
                              {item.site}
                            </Link>
                            <span className="min-w-0 truncate text-xs text-muted-foreground">
                              {commitTitle(item.gitMessage) ??
                                shortSha(item.gitSha)}
                            </span>
                          </span>
                          <span className="flex items-center gap-1.5 text-xs">
                            <DeploymentDot status={item.status} />
                            <span
                              className={cn(
                                TONE_TEXT[deploymentTone(item.status)],
                              )}
                            >
                              {item.status}
                            </span>
                            <span className="font-mono text-muted-foreground">
                              {shortSha(item.gitSha)}
                            </span>
                            {item.kind !== "production" ? (
                              <span className="text-muted-foreground">
                                {item.kind}
                              </span>
                            ) : null}
                          </span>
                        </span>
                        <time
                          dateTime={item.createdAt}
                          title={new Date(item.createdAt).toLocaleString()}
                          className="text-xs tabular-nums text-muted-foreground"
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
        ) : null}

        <Section
          title="Activity"
          actions={
            <Link
              href={`${groupHref(group)}/activity`}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-accent-strong"
            >
              All
              <ArrowRight aria-hidden className="size-3" />
            </Link>
          }
        >
          {activity.data ? (
            activity.data.length === 0 ? (
              <p className="text-xs text-muted-foreground">—</p>
            ) : (
              <ActivityList
                entries={activity.data.slice(0, RECENT_ACTIVITY)}
                showGroup={false}
              />
            )
          ) : (
            <ActivitySkeleton rows={6} />
          )}
        </Section>
      </div>
    </ConsolePage>
  );
}
