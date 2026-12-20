"use client";

import { Button } from "@repo/ui/button";
import { Section } from "@repo/ui/section";
import { cn } from "@repo/ui/utils";
import { ArrowRight, Layers, RefreshCw } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { ConsolePage } from "@/components/console/page";
import { useNow } from "@/components/console/use-now";
import { FrameworkMark, ResourceMark } from "@/components/marks";
import { NEW_LABEL, type NewType } from "@/lib/console/create-model";
import { recentRepositories } from "@/lib/console/repo-picker";
import { createFormHref, importRepoHref } from "@/lib/console/routes";
import { GithubBlocked, RepoRow, RepoRowsSkeleton, useGithub } from "./github";

const RECENT = 6;

const PROVISION: readonly Exclude<NewType, "Deniz.Web/sites">[] = [
  "Deniz.Data/postgresDatabases",
  "Deniz.Data/mongoDatabases",
  "Deniz.Data/redisCaches",
  "Deniz.Storage/buckets",
  "Deniz.Search/meiliIndexes",
  "Deniz.KeyVault/vaults",
  "Deniz.Scheduler/jobs",
];

function withGroup(path: string, group: string): string {
  if (!group) return path;
  return `${path}${path.includes("?") ? "&" : "?"}group=${encodeURIComponent(group)}`;
}

function ProvisionTile({
  href,
  mark,
  label,
  detail,
}: {
  href: string;
  mark: ReactNode;
  label: string;
  detail: string;
}) {
  return (
    <Link
      href={href}
      className="group/tile flex min-w-0 items-center gap-3 rounded-lg border border-border/70 px-3 py-2.5 transition-colors hover:border-border hover:bg-surface/60 focus-visible:border-ring/60 focus-visible:bg-surface/70 focus-visible:outline-none"
    >
      {mark}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] font-medium text-accent-strong">
          {label}
        </span>
        <span className="truncate font-mono text-[11px] text-muted-foreground">
          {detail}
        </span>
      </span>
      <ArrowRight
        aria-hidden
        className="size-3.5 shrink-0 -translate-x-1 text-muted-foreground opacity-0 transition-all duration-200 group-hover/tile:translate-x-0 group-hover/tile:opacity-100 motion-reduce:transition-none"
      />
    </Link>
  );
}

function ImportSection({ group }: { group: string }) {
  const { state, sync, syncing, syncError, reload } = useGithub();
  const now = useNow(60_000);
  const recent =
    state.kind === "ready"
      ? recentRepositories(state.repositories, RECENT)
      : [];
  const total = state.kind === "ready" ? state.repositories.length : undefined;
  return (
    <Section
      title="Import Git repository"
      count={total}
      actions={
        state.kind === "ready" ? (
          <>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Sync installations"
              title="Sync installations"
              disabled={syncing}
              onClick={() => void sync()}
            >
              <RefreshCw className={cn(syncing && "animate-spin")} />
            </Button>
            <Button asChild variant="ghost" size="sm">
              <Link href={withGroup("/new/site", group)}>
                All repositories
                <ArrowRight />
              </Link>
            </Button>
          </>
        ) : null
      }
    >
      {state.kind === "loading" ? (
        <RepoRowsSkeleton rows={RECENT} />
      ) : state.kind === "ready" ? (
        recent.length === 0 ? (
          <p className="py-4 text-sm text-muted-foreground">No repositories</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border/60">
            {recent.map((repo) => (
              <RepoRow
                key={repo.fullName}
                repo={repo}
                href={importRepoHref(repo.owner, repo.name, group || null)}
                now={now}
              />
            ))}
          </ul>
        )
      ) : (
        <GithubBlocked
          state={state}
          sync={() => void sync()}
          syncing={syncing}
          syncError={syncError}
          onRetry={reload}
          group={group || null}
          compact
        />
      )}
      {syncError && state.kind === "ready" ? (
        <p role="alert" className="text-xs text-status-critical">
          {syncError}
        </p>
      ) : null}
    </Section>
  );
}

/** `/new`: import from Git first, then every other kind of resource. */
export function NewChooser({ group }: { group: string }) {
  return (
    <ConsolePage className="gap-10">
      <header className="flex flex-col gap-1">
        <h1 className="font-calistoga text-3xl leading-tight text-accent-strong">
          New
        </h1>
        {group ? (
          <p className="text-xs text-muted-foreground">
            in <span className="font-mono">{group}</span>
          </p>
        ) : null}
      </header>
      <div className="grid gap-x-14 gap-y-12 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <ImportSection group={group} />
        <div className="flex flex-col gap-10">
          <Section title="Provision">
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
              {PROVISION.map((type) => (
                <ProvisionTile
                  key={type}
                  href={createFormHref(type, group || null)}
                  mark={<ResourceMark type={type} tile size="md" />}
                  label={NEW_LABEL[type]}
                  detail={type.split("/")[1] ?? type}
                />
              ))}
            </div>
          </Section>
          <Section title="Other">
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
              <ProvisionTile
                href="/new?type=group"
                mark={
                  <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-surface text-muted-foreground ring-1 ring-border/80 ring-inset dark:bg-surface/70">
                    <Layers aria-hidden className="size-4" strokeWidth={1.75} />
                  </span>
                }
                label="Resource group"
                detail="resourceGroups"
              />
              <ProvisionTile
                href={createFormHref("Deniz.Web/sites", group || null)}
                mark={<FrameworkMark framework={null} tile size="md" />}
                label="Site from form"
                detail="sites"
              />
            </div>
          </Section>
        </div>
      </div>
    </ConsolePage>
  );
}
