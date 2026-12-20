"use client";

import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { ExternalLink, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { type Facet, FilterBar } from "@/components/console/filter-bar";
import { ConsolePage } from "@/components/console/page";
import { SortHeader } from "@/components/console/sort-header";
import { useNow } from "@/components/console/use-now";
import { useUrlState } from "@/components/console/use-url-state";
import { ServiceMark } from "@/components/marks";
import {
  filterRepositories,
  REPO_SORT_KEYS,
  REPO_USAGE,
  type RepoSortKey,
  type RepoUsage,
  repositoryOwners,
} from "@/lib/console/repo-picker";
import { importRepoHref } from "@/lib/console/routes";
import {
  formatSort,
  parseSort,
  type SortState,
  toggleSort,
} from "@/lib/console/sort";
import { GithubBlocked, RepoRow, RepoRowsSkeleton, useGithub } from "./github";

const PAGE_SIZE = 40;
const DEFAULT_SORT: SortState<RepoSortKey> = { key: "pushed", desc: true };

function isUsage(value: string): value is RepoUsage {
  return REPO_USAGE.some((usage) => usage === value);
}

function visibilityOf(value: string): "public" | "private" | null {
  return value === "public" || value === "private" ? value : null;
}

/** A small "New / …" line above import titles. */
export function ImportCrumbs({
  trail,
}: {
  trail: readonly { href: string; label: string }[];
}) {
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
        {trail.map((crumb) => (
          <li key={crumb.href} className="flex items-center gap-1.5">
            <Link
              href={crumb.href}
              className="transition-colors hover:text-accent-strong"
            >
              {crumb.label}
            </Link>
            <span aria-hidden className="text-border">
              /
            </span>
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** `/new/site`: every repository the GitHub App can read, newest push first. */
export function RepositoryPicker() {
  const url = useUrlState();
  const now = useNow(60_000);
  const group = url.get("group");
  const { state, sync, syncing, syncError, reload } = useGithub();
  const [limit, setLimit] = useState(PAGE_SIZE);

  const query = url.get("q");
  const owners = url.getAll("owner");
  const usageRaw = url.get("usage");
  const usage = isUsage(usageRaw) ? usageRaw : null;
  const visibility = visibilityOf(url.get("visibility"));
  const sort = parseSort(url.get("sort"), REPO_SORT_KEYS, DEFAULT_SORT);

  const repositories = state.kind === "ready" ? state.repositories : [];
  const rows = filterRepositories(
    repositories,
    { query, owners, usage, visibility },
    sort,
  );
  const shown = rows.slice(0, limit);
  const installUrl =
    state.kind === "ready" ? state.connection.installUrl : null;

  const facets: Facet[] = [
    {
      key: "owner",
      label: "Owner",
      options: repositoryOwners(repositories).map(({ owner, count }) => ({
        value: owner,
        label: owner,
        hint: count,
        icon: <ServiceMark service="github" size="sm" />,
      })),
      selected: owners,
      onChange: (value) => url.set({ owner: value }),
    },
    {
      key: "usage",
      label: "Imported",
      single: true,
      options: [
        {
          value: "new",
          label: "Not imported",
          hint: repositories.filter((repo) => repo.sites.length === 0).length,
        },
        {
          value: "imported",
          label: "Imported",
          hint: repositories.filter((repo) => repo.sites.length > 0).length,
        },
      ],
      selected: usage ? [usage] : [],
      onChange: (value) => url.set({ usage: value[0] ?? null }),
    },
    {
      key: "visibility",
      label: "Visibility",
      single: true,
      options: [
        { value: "public", label: "Public" },
        { value: "private", label: "Private" },
      ],
      selected: visibility ? [visibility] : [],
      onChange: (value) => url.set({ visibility: value[0] ?? null }),
    },
  ];

  const onSort = (key: RepoSortKey) => {
    const next = toggleSort(sort, key, ["pushed"]);
    url.set({
      sort:
        next.key === DEFAULT_SORT.key && next.desc === DEFAULT_SORT.desc
          ? null
          : formatSort(next),
    });
  };

  return (
    <ConsolePage className="gap-6">
      <header className="flex flex-col gap-2">
        <ImportCrumbs
          trail={[
            {
              href: group ? `/new?group=${encodeURIComponent(group)}` : "/new",
              label: "New",
            },
          ]}
        />
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="font-calistoga text-3xl leading-tight text-accent-strong">
              Import repository
            </h1>
            {group ? (
              <p className="text-xs text-muted-foreground">
                into <span className="font-mono">{group}</span>
              </p>
            ) : null}
          </div>
          {state.kind === "ready" ? (
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                disabled={syncing}
                onClick={() => void sync()}
              >
                <RefreshCw className={cn(syncing && "animate-spin")} />
                Sync
              </Button>
              {installUrl ? (
                <Button asChild variant="ghost" size="sm">
                  <a href={installUrl} target="_blank" rel="noreferrer">
                    <ServiceMark service="github" size="sm" />
                    {state.connection.installations.length} installation
                    {state.connection.installations.length === 1 ? "" : "s"}
                    <ExternalLink className="size-3 opacity-60" />
                  </a>
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
        {syncError && state.kind === "ready" ? (
          <p role="alert" className="text-xs text-status-critical">
            {syncError}
          </p>
        ) : null}
      </header>

      {state.kind === "loading" ? (
        <div className="flex flex-col gap-4">
          <div className="h-9" />
          <RepoRowsSkeleton rows={10} />
        </div>
      ) : state.kind !== "ready" ? (
        <GithubBlocked
          state={state}
          sync={() => void sync()}
          syncing={syncing}
          syncError={syncError}
          onRetry={reload}
          group={group || null}
        />
      ) : (
        <div className="flex flex-col gap-3">
          <FilterBar
            primary
            query={query}
            onQueryChange={(value) => {
              setLimit(PAGE_SIZE);
              url.set({ q: value });
            }}
            placeholder="Search repositories"
            facets={facets}
            shown={rows.length}
            total={repositories.length}
          />
          <div className="flex h-8 items-center gap-3 border-b">
            <span className="w-4 shrink-0" />
            <SortHeader
              column="name"
              sort={sort}
              onSort={onSort}
              className="flex-1"
            >
              Repository
            </SortHeader>
            <SortHeader column="pushed" sort={sort} onSort={onSort} align="end">
              Pushed
            </SortHeader>
            <span className="w-3.5 shrink-0" />
          </div>
          {rows.length === 0 ? (
            <p className="py-8 text-sm text-muted-foreground">
              {repositories.length === 0 ? "No repositories" : "No matches"}
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-border/60">
              {shown.map((repo) => (
                <RepoRow
                  key={repo.fullName}
                  repo={repo}
                  href={importRepoHref(repo.owner, repo.name, group || null)}
                  now={now}
                />
              ))}
            </ul>
          )}
          {rows.length > shown.length ? (
            <Button
              variant="ghost"
              size="sm"
              className="self-start text-muted-foreground"
              onClick={() => setLimit((current) => current + PAGE_SIZE)}
            >
              Show {Math.min(PAGE_SIZE, rows.length - shown.length)} more
              <span className="tabular-nums opacity-60">
                {shown.length}/{rows.length}
              </span>
            </Button>
          ) : null}
        </div>
      )}
    </ConsolePage>
  );
}
