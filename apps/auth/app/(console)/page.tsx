"use client";

import { describeUserAgent } from "@repo/auth-ui/user-agent";
import { usePoll } from "@repo/cloud-ui/use-poll";
import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  Figures,
  LoadFailure,
  ROW_LINK,
  TABLE_ROW,
} from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import { useNow } from "@repo/console/use-now";
import { useUrlState } from "@repo/console/use-url-state";
import type {
  DirectoryActivity,
  DirectoryUser,
  OAuthClientSummary,
  TenantDetail,
  TenantSummary,
} from "@repo/schemas/cloud";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect } from "react";
import { homeOf, useAccount } from "@/components/account-gate";
import { OwnerOnly } from "@/components/gates";
import { Age, QuietLine, TableSkeleton } from "@/components/parts";
import { api } from "@/lib/api";
import { directoryApi } from "@/lib/directory-api";
import { DAY_MS, hostOf, plural } from "@/lib/format";
import { tenantsApi } from "@/lib/tenants-api";
import { displayName, statusOf } from "@/lib/users";

const SHORTCUTS = [
  { name: "denizlg24.com", href: "https://denizlg24.com/admin/dashboard" },
  { name: "Forge", href: "https://forge.denizlg24.com" },
  { name: "Cloud", href: "https://cloud.denizlg24.com" },
  { name: "Storage", href: "https://storage.denizlg24.com" },
  { name: "Status", href: "https://status.denizlg24.com/admin" },
] as const;

const ACTIVITY_WINDOW = 500;
const RECENT = 12;
/** Invitations are only on an app's detail; past this many apps they are skipped. */
const INVITATION_SCAN = 12;

interface Estate {
  users: DirectoryUser[];
  apps: TenantSummary[];
  clients: OAuthClientSummary[];
  activity: DirectoryActivity[];
  details: TenantDetail[];
}

async function loadEstate(): Promise<Estate> {
  const [users, apps, clientList, activity] = await Promise.all([
    directoryApi.list(),
    tenantsApi.list(),
    api.clients(),
    directoryApi.activity({ limit: ACTIVITY_WINDOW }),
  ]);
  const details = (
    await Promise.allSettled(
      apps.slice(0, INVITATION_SCAN).map((app) => tenantsApi.detail(app.slug)),
    )
  ).flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
  return { users, apps, clients: clientList.clients, activity, details };
}

type Severity = "critical" | "warning";
interface AttentionItem {
  key: string;
  kind: "client" | "account" | "invitation" | "app";
  severity: Severity;
  name: string;
  sub: string;
  reason: string;
  href: string;
  at: string | null;
}

const KIND_LABEL: Record<AttentionItem["kind"], string> = {
  client: "Client",
  account: "Account",
  invitation: "Invitation",
  app: "App",
};

function buildAttention(estate: Estate, now: number): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const client of estate.clients) {
    if (client.disabled && client.activeGrants > 0) {
      items.push({
        key: `client:${client.clientId}`,
        kind: "client",
        severity: "critical",
        name: client.name ?? client.clientId,
        sub: client.clientId,
        reason: `Disabled but ${plural(client.activeGrants, "grant")} still active`,
        href: `/clients/${encodeURIComponent(client.clientId)}`,
        at: client.lastIssuedAt,
      });
    }
  }
  for (const user of estate.users) {
    const status = statusOf(user);
    if (status !== "active") {
      items.push({
        key: `status:${user.id}`,
        kind: "account",
        severity: status === "banned" ? "critical" : "warning",
        name: displayName(user),
        sub: user.email,
        reason: status === "banned" ? "Banned" : `Status ${user.status}`,
        href: `/users/${encodeURIComponent(user.id)}`,
        at: user.lastSeenAt,
      });
    } else if (user.realm === "cloud" && !user.twoFactorEnabled) {
      items.push({
        key: `mfa:${user.id}`,
        kind: "account",
        severity: "warning",
        name: displayName(user),
        sub: user.email,
        reason: "Cloud account without two-factor",
        href: `/users/${encodeURIComponent(user.id)}`,
        at: user.lastSeenAt,
      });
    }
  }
  const publicWithout = estate.users.filter(
    (user) => user.realm === "public" && !user.twoFactorEnabled,
  ).length;
  if (publicWithout > 0) {
    items.push({
      key: "mfa:public",
      kind: "account",
      severity: "warning",
      name: plural(publicWithout, "public account"),
      sub: "public realm",
      reason: "Without two-factor",
      href: "/users?realm=public&mfa=off",
      at: null,
    });
  }
  for (const detail of estate.details) {
    for (const invite of detail.invitations) {
      const expired = Date.parse(invite.expiresAt) < now;
      items.push({
        key: `invite:${invite.id}`,
        kind: "invitation",
        severity: expired ? "critical" : "warning",
        name: invite.email,
        sub: detail.tenant.name,
        reason: expired ? "Invitation expired" : "Invitation pending",
        href: `/apps/${encodeURIComponent(detail.tenant.slug)}/access`,
        at: invite.expiresAt,
      });
    }
  }
  for (const app of estate.apps) {
    if (app.disabled) {
      items.push({
        key: `app:${app.slug}`,
        kind: "app",
        severity: "warning",
        name: app.name,
        sub: app.slug,
        reason: "App disabled",
        href: `/apps/${encodeURIComponent(app.slug)}/settings`,
        at: null,
      });
    }
  }
  return items.sort((a, b) =>
    a.severity === b.severity ? 0 : a.severity === "critical" ? -1 : 1,
  );
}

const ATTENTION_ROW =
  "grid grid-cols-[0.375rem_minmax(0,1fr)_3.5rem] items-center gap-x-3 py-2 md:grid-cols-[0.375rem_minmax(0,16rem)_minmax(0,1fr)_4rem] md:gap-x-4";

function Attention({ items }: { items: AttentionItem[] }) {
  const url = useUrlState();
  const query = url.get("aq");
  const kinds = url.getAll("akind");
  if (items.length === 0) {
    return (
      <ConsoleSection label="Attention">
        <QuietLine>Nothing needs attention</QuietLine>
      </ConsoleSection>
    );
  }
  const present = (["client", "account", "invitation", "app"] as const).filter(
    (kind) => items.some((item) => item.kind === kind),
  );
  const shown = items.filter(
    (item) =>
      (kinds.length === 0 || kinds.includes(item.kind)) &&
      matchesQuery(query, [item.name, item.sub, item.reason]),
  );
  return (
    <ConsoleSection label="Attention" count={items.length}>
      {items.length > 6 ? (
        <FilterBar
          compact
          query={query}
          onQueryChange={(value) => url.set({ aq: value })}
          placeholder="Filter attention"
          shown={shown.length}
          total={items.length}
          facets={[
            {
              key: "kind",
              label: "Kind",
              options: present.map((kind) => ({
                value: kind,
                label: KIND_LABEL[kind],
                hint: items.filter((item) => item.kind === kind).length,
              })),
              selected: kinds,
              onChange: (value) => url.set({ akind: value }),
            },
          ]}
        />
      ) : null}
      {shown.length === 0 ? (
        <QuietLine>No matches</QuietLine>
      ) : (
        <ul className="flex flex-col divide-y divide-border/60">
          {shown.map((item) => (
            <li key={item.key} className={TABLE_ROW}>
              <div className={ATTENTION_ROW}>
                <span
                  aria-hidden
                  className={cn(
                    "mt-[7px] size-1.5 self-start rounded-full",
                    item.severity === "critical"
                      ? "bg-status-critical"
                      : "bg-status-warning",
                  )}
                />
                <span className="flex min-w-0 flex-col">
                  <Link href={item.href} className={ROW_LINK}>
                    {item.name}
                  </Link>
                  <span className="truncate font-mono text-[11px] text-muted-foreground">
                    {item.sub}
                  </span>
                  <span className="truncate text-xs text-foreground md:hidden">
                    {item.reason}
                  </span>
                </span>
                <span className="hidden min-w-0 truncate text-[13px] text-foreground md:block">
                  <span className="sr-only">{KIND_LABEL[item.kind]}: </span>
                  {item.reason}
                </span>
                <Age
                  value={item.at}
                  future={item.kind === "invitation"}
                  empty=""
                  className="text-right text-xs text-muted-foreground"
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </ConsoleSection>
  );
}

const RECENT_ROW =
  "grid grid-cols-[minmax(0,1fr)_3.5rem] items-center gap-x-4 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_3.5rem]";

function Recent({ activity }: { activity: DirectoryActivity[] }) {
  const rows = activity.slice(0, RECENT);
  return (
    <ConsoleSection
      label="Recent sign-ins"
      actions={
        <Link
          href="/activity"
          className="flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-accent-strong"
        >
          All sign-ins
          <ArrowRight className="size-3" />
        </Link>
      }
    >
      {rows.length === 0 ? (
        <QuietLine>—</QuietLine>
      ) : (
        <ul className="flex flex-col divide-y divide-border/60">
          {rows.map((row) => (
            <li key={row.sessionId} className={TABLE_ROW}>
              <div className={cn(RECENT_ROW, "min-h-9 py-1.5 md:py-0")}>
                <span className="flex min-w-0 flex-col md:flex-row md:items-center md:gap-2">
                  <Link
                    href={`/users/${encodeURIComponent(row.userId)}/sessions`}
                    className={ROW_LINK}
                  >
                    {row.username ?? row.email}
                  </Link>
                  <span className="truncate text-xs text-muted-foreground md:hidden">
                    {describeUserAgent(row.userAgent).label}
                  </span>
                </span>
                <span className="hidden truncate text-[13px] text-foreground md:block">
                  {describeUserAgent(row.userAgent).label}
                </span>
                <span className="hidden truncate font-mono text-xs text-muted-foreground md:block">
                  {row.ipAddress ?? "—"}
                </span>
                <Age
                  value={row.createdAt}
                  className="text-right text-xs text-muted-foreground"
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </ConsoleSection>
  );
}

function FiguresSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-x-8 gap-y-5 sm:grid-cols-3 lg:flex lg:gap-x-12">
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="flex flex-col gap-2">
          <Skeleton className="h-2.5 w-16" />
          <Skeleton className="h-7 w-10" />
        </div>
      ))}
    </div>
  );
}

function Overview() {
  const load = useCallback(loadEstate, []);
  const { data, error, reload } = usePoll(load, 60_000);
  const now = useNow(60_000);

  if (!data && error) {
    return (
      <ConsolePage>
        <ConsoleTitle title="Overview" />
        <LoadFailure error={error} onRetry={() => void reload()} />
      </ConsolePage>
    );
  }

  const active = data?.activity.filter((row) => row.active).length ?? 0;
  const capped = (data?.activity.length ?? 0) >= ACTIVITY_WINDOW;
  const lastDay =
    data?.activity.filter((row) => Date.parse(row.createdAt) >= now - DAY_MS)
      .length ?? 0;
  const withoutMfa =
    data?.users.filter((user) => !user.twoFactorEnabled).length ?? 0;
  const firstParty =
    data?.clients.filter((client) => client.kind !== "dynamic").length ?? 0;

  return (
    <ConsolePage>
      <ConsoleTitle title="Overview" />
      {data ? (
        <Figures
          figures={[
            { label: "Accounts", value: data.users.length, href: "/users" },
            { label: "Apps", value: data.apps.length, href: "/apps" },
            {
              label: "Clients",
              value: firstParty,
              href: "/clients",
              detail: `${data.clients.length - firstParty} self-registered`,
            },
            {
              label: "Active sessions",
              value: capped ? `${active}+` : active,
              href: "/activity?state=active",
            },
            { label: "Sign-ins 24h", value: lastDay, href: "/activity" },
            {
              label: "Without 2FA",
              value: withoutMfa,
              tone: withoutMfa > 0 ? "warning" : "muted",
              href: withoutMfa > 0 ? "/users?mfa=off" : undefined,
            },
          ]}
        />
      ) : (
        <FiguresSkeleton />
      )}
      {data ? (
        <Attention items={buildAttention(data, now)} />
      ) : (
        <TableSkeleton
          row={ATTENTION_ROW}
          columns={["w-24", "ml-auto w-6"]}
          rows={4}
        />
      )}
      {data ? <Recent activity={data.activity} /> : null}
      <ConsoleSection label="Shortcuts">
        <ul className="grid gap-x-8 sm:grid-cols-2 lg:grid-cols-3">
          {SHORTCUTS.map((shortcut) => (
            <li key={shortcut.href} className="border-b border-border/60">
              <a
                href={shortcut.href}
                className="group flex h-9 items-center gap-3 text-[13px] transition-colors"
              >
                <span className="font-medium text-accent-strong">
                  {shortcut.name}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">
                  {hostOf(shortcut.href)}
                </span>
                <ArrowUpRight className="size-3.5 text-muted-foreground transition-colors group-hover:text-accent-strong" />
              </a>
            </li>
          ))}
        </ul>
      </ConsoleSection>
    </ConsolePage>
  );
}

/** Only the owner has an overview; everyone else lands on their own home. */
export default function HomePage() {
  const account = useAccount();
  const router = useRouter();
  const home = homeOf(account);
  useEffect(() => {
    if (home !== "/") router.replace(home);
  }, [home, router]);
  if (home !== "/") return null;
  return (
    <OwnerOnly title="Overview">
      <Overview />
    </OwnerOnly>
  );
}
