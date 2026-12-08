"use client";

import { pluralize } from "@repo/cloud-ui/format";
import { Button } from "@repo/ui/button";
import { EmptyState } from "@repo/ui/empty-state";
import { Section } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { FilterTabs } from "@repo/ui/toolbar";
import { cn } from "@repo/ui/utils";
import { ArrowUpRight, Loader2, Plus, RefreshCw } from "lucide-react";
import { type ReactNode, useState } from "react";
import { FilterBar } from "@/components/console/filter-bar";
import { LoadFailure } from "@/components/console/page";
import { useNow } from "@/components/console/use-now";
import { useUrlState } from "@/components/console/use-url-state";
import {
  type GithubState,
  RepoRow,
  RepoRowsSkeleton,
  useGithub,
} from "@/components/import/github";
import { ServiceMark } from "@/components/marks";
import {
  countByInstallation,
  githubAppSlug,
  githubInstallationSettingsUrl,
  repositorySelectionLabel,
} from "@/lib/console/integrations";
import {
  filterRepositories,
  REPO_USAGE,
  type RepoUsage,
} from "@/lib/console/repo-picker";
import { importRepoHref } from "@/lib/console/routes";
import type {
  GithubInstallation,
  GithubRepository,
} from "@/lib/product-schemas";

const PAGE_SIZE = 50;

type Tone = "good" | "warning" | "muted" | "critical";

const TONE_DOT: Record<Tone, string> = {
  good: "bg-status-good",
  warning: "bg-status-warning",
  critical: "bg-status-critical",
  muted: "bg-muted-foreground/50",
};

/**
 * One integration's head: mark, name, status and its actions. Integrations
 * other than GitHub (Cloudflare, …) get their own block with this head.
 */
function IntegrationHead({
  mark,
  name,
  tone,
  status,
  meta,
  actions,
}: {
  mark: ReactNode;
  name: string;
  tone: Tone;
  status: string;
  meta?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 items-center gap-4">
        {mark}
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="font-calistoga text-2xl leading-none text-accent-strong">
            {name}
          </h2>
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden
                className={cn("size-1.5 rounded-full", TONE_DOT[tone])}
              />
              <span className="text-accent-strong">{status}</span>
            </span>
            {meta}
          </p>
        </div>
      </div>
      {actions ? (
        <div className="flex shrink-0 items-center gap-1.5">{actions}</div>
      ) : null}
    </div>
  );
}

function headOf(state: GithubState): { tone: Tone; status: string } {
  switch (state.kind) {
    case "loading":
      return { tone: "muted", status: "Checking" };
    case "unconfigured":
      return { tone: "muted", status: "App not configured" };
    case "no-installations":
      return { tone: "warning", status: "No installations" };
    case "error":
      return { tone: "critical", status: "Unavailable" };
    case "ready":
      return {
        tone: state.connection.installations.some((i) => i.suspended)
          ? "warning"
          : "good",
        status: "Connected",
      };
  }
}

function AccountAvatar({ login }: { login: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span
        aria-hidden
        className="flex size-7 shrink-0 items-center justify-center rounded-full bg-surface font-calistoga text-xs text-accent-strong uppercase dark:bg-muted"
      >
        {login.charAt(0)}
      </span>
    );
  }
  return (
    <img
      src={`https://github.com/${encodeURIComponent(login)}.png?size=56`}
      alt=""
      width={28}
      height={28}
      loading="lazy"
      onError={() => setFailed(true)}
      className="size-7 shrink-0 rounded-full bg-surface ring-1 ring-border"
    />
  );
}

function InstallationRow({
  installation,
  repositories,
}: {
  installation: GithubInstallation;
  repositories: number | null;
}) {
  return (
    <li className="flex min-h-14 items-center gap-3 py-2.5">
      <AccountAvatar login={installation.accountLogin} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono text-[13px] text-accent-strong">
            {installation.accountLogin}
          </span>
          {installation.suspended ? (
            <span className="rounded-sm bg-status-critical/12 px-1 text-[10px] font-medium tracking-[0.06em] text-status-critical uppercase dark:bg-status-critical/20">
              Suspended
            </span>
          ) : null}
        </span>
        <span className="truncate text-xs text-muted-foreground">
          {installation.accountType ?? "Account"} ·{" "}
          {repositorySelectionLabel(installation.repositorySelection)}
        </span>
      </div>
      <span className="hidden w-24 shrink-0 text-right text-xs tabular-nums text-muted-foreground sm:block">
        {repositories === null
          ? "—"
          : pluralize(repositories, "repository", "repositories")}
      </span>
      <Button
        asChild
        variant="ghost"
        size="icon-sm"
        className="text-muted-foreground"
      >
        <a
          href={githubInstallationSettingsUrl(installation)}
          target="_blank"
          rel="noreferrer"
          aria-label={`Configure ${installation.accountLogin} on GitHub`}
          title="Configure on GitHub"
        >
          <ArrowUpRight />
        </a>
      </Button>
    </li>
  );
}

function isUsage(value: string): value is RepoUsage {
  return REPO_USAGE.some((usage) => usage === value);
}

function Repositories({
  installations,
  repositories,
}: {
  installations: GithubInstallation[];
  repositories: GithubRepository[];
}) {
  const url = useUrlState();
  const now = useNow();
  const [limit, setLimit] = useState(PAGE_SIZE);
  const query = url.get("q");
  const accounts = url.getAll("account");
  const visibility = url.get("visibility");
  const usage = url.get("usage");
  const sort = url.get("sort") === "name" ? "name" : "pushed";

  const ids = new Set(
    installations
      .filter((installation) => accounts.includes(installation.accountLogin))
      .map((installation) => installation.installationId),
  );
  const scoped =
    accounts.length === 0
      ? repositories
      : repositories.filter((repo) => ids.has(repo.installationId));
  const rows = filterRepositories(
    scoped,
    {
      query,
      usage: isUsage(usage) ? usage : null,
      visibility:
        visibility === "public" || visibility === "private" ? visibility : null,
    },
    { key: sort, desc: sort === "pushed" },
  );
  const counts = countByInstallation(repositories);
  const shown = rows.slice(0, limit);

  return (
    <Section
      title="Repositories"
      count={
        rows.length === repositories.length
          ? repositories.length
          : `${rows.length}/${repositories.length}`
      }
    >
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => {
          setLimit(PAGE_SIZE);
          url.set({ q: value });
        }}
        placeholder="Search repositories"
        facets={[
          {
            key: "account",
            label: "Account",
            selected: accounts,
            onChange: (value) => url.set({ account: value }),
            options: installations.map((installation) => ({
              value: installation.accountLogin,
              label: installation.accountLogin,
              hint: counts.get(installation.installationId) ?? 0,
            })),
          },
          {
            key: "visibility",
            label: "Visibility",
            single: true,
            selected: visibility ? [visibility] : [],
            onChange: (value) => url.set({ visibility: value.at(-1) ?? null }),
            options: [
              { value: "public", label: "Public" },
              { value: "private", label: "Private" },
            ],
          },
          {
            key: "usage",
            label: "Usage",
            single: true,
            selected: usage ? [usage] : [],
            onChange: (value) => url.set({ usage: value.at(-1) ?? null }),
            options: [
              { value: "imported", label: "Imported" },
              { value: "new", label: "Not imported" },
            ],
          },
        ]}
      >
        <FilterTabs
          value={sort}
          onChange={(value) =>
            url.set({ sort: value === "name" ? value : null })
          }
          options={[
            { value: "pushed", label: "Recent" },
            { value: "name", label: "Name" },
          ]}
        />
      </FilterBar>
      {rows.length === 0 ? (
        <EmptyState compact label="No repositories" />
      ) : (
        <>
          <ul className="flex flex-col divide-y divide-border/60">
            {shown.map((repo) => (
              <RepoRow
                key={repo.fullName}
                repo={repo}
                now={now}
                href={importRepoHref(repo.owner, repo.name, null)}
              />
            ))}
          </ul>
          {rows.length > shown.length ? (
            <div className="flex justify-center border-t pt-3">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setLimit((current) => current + PAGE_SIZE)}
              >
                Show {Math.min(PAGE_SIZE, rows.length - shown.length)} more
              </Button>
            </div>
          ) : null}
        </>
      )}
    </Section>
  );
}

function InstallationsSkeleton() {
  return (
    <ul className="flex flex-col divide-y divide-border/60">
      {[0, 1].map((index) => (
        <li key={index} className="flex h-14 items-center gap-3">
          <Skeleton className="size-7 rounded-full" />
          <div className="flex flex-col gap-1.5">
            <Skeleton className="h-3 w-28" />
            <Skeleton className="h-2.5 w-40" />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function IntegrationsSettings() {
  const { state, sync, syncing, syncError, reload } = useGithub();
  const head = headOf(state);
  const installUrl =
    state.kind === "ready"
      ? state.connection.installUrl
      : state.kind === "no-installations"
        ? state.installUrl
        : null;
  const slug = githubAppSlug(installUrl);
  const installations =
    state.kind === "ready" ? state.connection.installations : [];
  const counts =
    state.kind === "ready" ? countByInstallation(state.repositories) : null;
  const canSync = state.kind === "ready" || state.kind === "no-installations";

  return (
    <section aria-label="GitHub" className="flex flex-col gap-10">
      <IntegrationHead
        mark={<ServiceMark service="github" tile size="lg" />}
        name="GitHub"
        tone={head.tone}
        status={head.status}
        meta={
          <>
            {slug ? (
              <a
                href={`https://github.com/apps/${slug}`}
                target="_blank"
                rel="noreferrer"
                className="font-mono transition-colors hover:text-accent-strong"
              >
                {slug}
              </a>
            ) : null}
            {state.kind === "ready" ? (
              <span className="tabular-nums">
                {pluralize(installations.length, "installation")} ·{" "}
                {pluralize(
                  state.repositories.length,
                  "repository",
                  "repositories",
                )}
              </span>
            ) : null}
          </>
        }
        actions={
          <>
            {canSync ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={syncing}
                onClick={() => void sync()}
                className="text-muted-foreground"
              >
                {syncing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                Sync
              </Button>
            ) : null}
            {installUrl ? (
              <Button
                asChild
                size="sm"
                variant={installations.length === 0 ? "default" : "outline"}
              >
                <a href={installUrl} target="_blank" rel="noreferrer">
                  <Plus />
                  {installations.length === 0 ? "Install" : "Add account"}
                </a>
              </Button>
            ) : null}
          </>
        }
      />
      {syncError ? (
        <p role="alert" className="-mt-6 text-xs text-status-critical">
          {syncError}
        </p>
      ) : null}

      {state.kind === "error" ? (
        <LoadFailure
          error={state.message}
          unreachable={state.unreachable}
          onRetry={reload}
        />
      ) : state.kind === "unconfigured" ? null : (
        <Section
          title="Installations"
          count={state.kind === "ready" ? installations.length : undefined}
        >
          {state.kind === "loading" ? (
            <InstallationsSkeleton />
          ) : installations.length === 0 ? (
            <EmptyState compact label="No installations" />
          ) : (
            <ul className="flex flex-col divide-y divide-border/60">
              {installations.map((installation) => (
                <InstallationRow
                  key={installation.installationId}
                  installation={installation}
                  repositories={counts?.get(installation.installationId) ?? 0}
                />
              ))}
            </ul>
          )}
        </Section>
      )}

      {state.kind === "ready" ? (
        <Repositories
          installations={installations}
          repositories={state.repositories}
        />
      ) : state.kind === "loading" ? (
        <Section title="Repositories">
          <RepoRowsSkeleton rows={8} />
        </Section>
      ) : null}
    </section>
  );
}
