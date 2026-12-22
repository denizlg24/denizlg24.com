"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { ArrowRight, Loader2, Lock, RefreshCw } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import { FrameworkMark, ServiceMark } from "@/components/marks";
import { shortAge } from "@/lib/console/format";
import { importedAs } from "@/lib/console/repo-picker";
import { createFormHref } from "@/lib/console/routes";
import { ALL } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { github } from "@/lib/product-api";
import {
  githubConnectionQuery,
  githubRepositoriesQuery,
  repoBadgeQuery,
} from "@/lib/product-queries";
import type { GithubConnection, GithubRepository } from "@/lib/product-schemas";

export type GithubState =
  | { kind: "loading" }
  | { kind: "unconfigured" }
  | { kind: "no-installations"; installUrl: string | null }
  | { kind: "error"; message: string; unreachable: boolean }
  | {
      kind: "ready";
      connection: GithubConnection;
      repositories: GithubRepository[];
    };

/**
 * The GitHub side of import, read once and shared: the connection decides
 * whether repositories are asked for at all, so an unconfigured API never
 * sees a request it can only answer with 503.
 */
export function useGithub() {
  const connection = useQuery(githubConnectionQuery, ALL);
  const usable =
    connection.data?.configured === true &&
    connection.data.installations.length > 0;
  const repositories = useQuery(githubRepositoriesQuery, usable ? ALL : null);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  const sync = async () => {
    setSyncing(true);
    setSyncError(null);
    try {
      await github.syncInstallations();
      await githubConnectionQuery.load(ALL, true);
      await githubRepositoriesQuery.load(ALL, true);
      const refreshError =
        githubConnectionQuery.snapshot(ALL).error ??
        githubRepositoriesQuery.snapshot(ALL).error;
      if (refreshError) setSyncError(refreshError);
    } catch (error) {
      setSyncError(errorMessage(error));
    } finally {
      setSyncing(false);
    }
  };

  const reload = () => {
    void connection.reload();
    if (usable) void repositories.reload();
  };

  let state: GithubState;
  if (connection.data?.configured === false) state = { kind: "unconfigured" };
  else if (connection.data && connection.data.installations.length === 0) {
    state = {
      kind: "no-installations",
      installUrl: connection.data.installUrl,
    };
  } else if (connection.data && repositories.data) {
    state = {
      kind: "ready",
      connection: connection.data,
      repositories: repositories.data,
    };
  } else {
    const failed = connection.data ? repositories : connection;
    if (failed.error && isGithubNotConfiguredStatus(failed.status)) {
      state = { kind: "unconfigured" };
    } else if (failed.error) {
      state = {
        kind: "error",
        message: failed.error,
        unreachable: failed.unreachable,
      };
    } else state = { kind: "loading" };
  }

  return { state, sync, syncing, syncError, reload };
}

/** The github routes answer 503 `GITHUB_NOT_CONFIGURED` without an App. */
function isGithubNotConfiguredStatus(status: number | null): boolean {
  return status === 503;
}

/** The one action GitHub offers when it has nothing to list: install, then sync. */
export function GithubBlocked({
  state,
  sync,
  syncing,
  syncError,
  onRetry,
  group = null,
  compact = false,
}: {
  state: Exclude<GithubState, { kind: "ready" } | { kind: "loading" }>;
  sync: () => void;
  syncing: boolean;
  syncError: string | null;
  onRetry: () => void;
  group?: string | null;
  compact?: boolean;
}) {
  const title =
    state.kind === "unconfigured"
      ? "GitHub App not configured"
      : state.kind === "no-installations"
        ? "No GitHub installations"
        : state.unreachable
          ? "API unreachable"
          : "GitHub unavailable";
  return (
    <div
      className={cn(
        "flex flex-col items-start gap-4",
        compact ? "py-4" : "py-10",
      )}
    >
      <div className="flex items-center gap-3">
        <ServiceMark service="github" tile size="lg" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-sm font-medium text-accent-strong">{title}</p>
          {state.kind === "error" && !state.unreachable ? (
            <p className="font-mono text-xs text-status-critical">
              {state.message}
            </p>
          ) : state.kind === "unconfigured" ? (
            <p className="font-mono text-xs text-muted-foreground">
              503 GITHUB_NOT_CONFIGURED
            </p>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {state.kind === "no-installations" && state.installUrl ? (
          <Button asChild size="sm">
            <a href={state.installUrl} target="_blank" rel="noreferrer">
              <ServiceMark service="github" size="sm" />
              Install
            </a>
          </Button>
        ) : null}
        {state.kind === "no-installations" ? (
          <Button
            variant="outline"
            size="sm"
            disabled={syncing}
            onClick={() => sync()}
          >
            {syncing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
            Sync
          </Button>
        ) : null}
        {state.kind === "error" ? (
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RefreshCw />
            Retry
          </Button>
        ) : null}
        <Button asChild variant="ghost" size="sm">
          <Link href={createFormHref("Deniz.Web/sites", group)}>
            Site from form
          </Link>
        </Button>
      </div>
      {syncError ? (
        <p role="alert" className="text-xs text-status-critical">
          {syncError}
        </p>
      ) : null}
    </div>
  );
}

/**
 * A repository's mark: the framework its root detects as, from the badge
 * batch; GitHub's own mark until that answers or when nothing is detected.
 */
export function RepoMark({
  repo,
  tile = false,
}: {
  repo: Pick<GithubRepository, "owner" | "name">;
  tile?: boolean;
}) {
  const badge = useQuery(repoBadgeQuery, `${repo.owner}/${repo.name}`);
  const framework = badge.data?.framework ?? null;
  const label = badge.data?.frameworkLabel ?? undefined;
  return (
    <span
      className="relative inline-flex shrink-0 items-center justify-center text-accent-strong"
      title={label}
    >
      {framework && framework !== "unknown" ? (
        <FrameworkMark
          framework={framework}
          label={label}
          tile={tile}
          size="md"
          className="animate-in fade-in-0 duration-300 motion-reduce:animate-none"
        />
      ) : (
        <ServiceMark
          service="github"
          tile={tile}
          size="md"
          className={cn(
            "text-muted-foreground",
            badge.loading && "animate-pulse motion-reduce:animate-none",
          )}
        />
      )}
    </span>
  );
}

export function TurboBadge({
  repo,
}: {
  repo: Pick<GithubRepository, "owner" | "name">;
}) {
  const badge = useQuery(repoBadgeQuery, `${repo.owner}/${repo.name}`);
  if (!badge.data?.isTurbo) return null;
  return (
    <span title="Turborepo" className="inline-flex">
      <ServiceMark service="turborepo" size="xs" label="Turborepo" />
    </span>
  );
}

export function PrivateBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-sm bg-surface px-1 text-[10px] font-medium tracking-[0.06em] text-muted-foreground uppercase dark:bg-muted/60">
      <Lock aria-hidden className="size-2.5" />
      Private
    </span>
  );
}

/**
 * One repository as a row: mark, `owner/name`, what it is, then where it is
 * already imported and when it was pushed. The whole row opens configure.
 */
export function RepoRow({
  repo,
  href,
  now,
  trailing,
}: {
  repo: GithubRepository;
  href: string;
  now: number;
  trailing?: ReactNode;
}) {
  const imported = importedAs(repo);
  return (
    <li className="group/row relative -mx-2 px-2 transition-colors hover:bg-surface/60 has-[a:focus-visible]:bg-surface/70">
      <div className="flex min-h-12 items-center gap-3 py-2">
        <RepoMark repo={repo} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-2">
            <Link
              href={href}
              className="min-w-0 truncate text-[13px] text-muted-foreground after:absolute after:inset-0 focus-visible:outline-none"
            >
              {repo.owner}
              <span className="text-muted-foreground/60">/</span>
              <span className="font-medium text-accent-strong">
                {repo.name}
              </span>
            </Link>
            <TurboBadge repo={repo} />
            {repo.private ? <PrivateBadge /> : null}
          </div>
          {repo.description || imported.length > 0 ? (
            <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
              {imported.length > 0 ? (
                <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] text-status-good">
                  <span
                    aria-hidden
                    className="size-1 rounded-full bg-current"
                  />
                  {imported[0]}
                  {imported.length > 1 ? (
                    <span className="text-muted-foreground">
                      +{imported.length - 1}
                    </span>
                  ) : null}
                </span>
              ) : null}
              {repo.description ? (
                <span className="min-w-0 truncate">{repo.description}</span>
              ) : null}
            </div>
          ) : null}
        </div>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {repo.pushedAt ? shortAge(repo.pushedAt, now) : "—"}
        </span>
        {trailing ?? (
          <ArrowRight
            aria-hidden
            className="size-3.5 shrink-0 -translate-x-1 text-muted-foreground opacity-0 transition-all duration-200 group-hover/row:translate-x-0 group-hover/row:opacity-100 motion-reduce:transition-none"
          />
        )}
      </div>
    </li>
  );
}

export function RepoRowsSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <ul className="flex flex-col divide-y divide-border/60">
      {Array.from({ length: rows }, (_, index) => (
        <li key={index} className="flex h-12 items-center gap-3">
          <Skeleton className="size-4 rounded-sm" />
          <Skeleton
            className="h-3"
            style={{ width: `${40 + ((index * 17) % 35)}%` }}
          />
          <Skeleton className="ml-auto h-3 w-8" />
        </li>
      ))}
    </ul>
  );
}
