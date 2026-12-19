"use client";

import { usePoll } from "@repo/cloud-ui/use-poll";
import {
  ConsolePage,
  ConsoleTabs,
  ConsoleTitle,
  EmptyLine,
  LoadFailure,
  MetaDot,
} from "@repo/console/page";
import type { TenantDetail } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import { type ReactNode, useCallback } from "react";
import { appHref, TENANT_ACCESS_LABELS } from "@/components/app-parts";
import { useAppScope } from "@/components/console-frame";
import { TwoFactorRequired } from "@/components/gates";
import { AppLogo, FactsSkeleton, TitleSkeleton } from "@/components/parts";
import { AppContext } from "@/components/record-context";
import { hostOf } from "@/lib/format";
import { loadTenantRoute, tenantsApi } from "@/lib/tenants-api";

const CRUMBS = [{ href: "/apps", label: "Apps" }];

function AppTitle({ detail }: { detail: TenantDetail }) {
  const { tenant } = detail;
  const base = appHref(tenant.slug);
  return (
    <>
      <ConsoleTitle
        crumbs={CRUMBS}
        mark={<AppLogo name={tenant.name} logoUrl={tenant.logoUrl} size="md" />}
        title={tenant.name}
        meta={
          <>
            <span>{tenant.slug}</span>
            {tenant.access === "superuser" ? null : (
              <>
                <MetaDot />
                <span>
                  you: {TENANT_ACCESS_LABELS[tenant.access].toLowerCase()}
                </span>
              </>
            )}
            {tenant.disabled ? (
              <>
                <MetaDot />
                <span className="text-status-warning">disabled</span>
              </>
            ) : null}
            {tenant.homepageUrl ? (
              <>
                <MetaDot />
                <a
                  href={tenant.homepageUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-0.5 transition-colors hover:text-accent-strong"
                >
                  {hostOf(tenant.homepageUrl)}
                  <ArrowUpRight className="size-3" />
                </a>
              </>
            ) : null}
          </>
        }
      />
      <ConsoleTabs
        tabs={[
          { href: base, label: "Overview", exact: true },
          {
            href: `${base}/clients`,
            label: "Clients",
            badge: detail.clients.length,
          },
          {
            href: `${base}/apis`,
            label: "APIs",
            badge: detail.resources.length,
          },
          { href: `${base}/users`, label: "Users", badge: tenant.userCount },
          {
            href: `${base}/members`,
            label: "Members",
            badge: detail.members.length,
          },
          {
            href: `${base}/access`,
            label: "Access",
            badge: detail.invitations.length || undefined,
          },
          { href: `${base}/settings`, label: "Settings" },
        ]}
      />
    </>
  );
}

function Loaded({
  detail,
  reload,
  children,
}: {
  detail: TenantDetail;
  reload: () => Promise<void>;
  children: ReactNode;
}) {
  useAppScope(detail);
  const pathname = usePathname();
  // A client's own page is a record of its own, titled by the client.
  const nested = pathname.startsWith(`${appHref(detail.tenant.slug)}/clients/`);
  return (
    <AppContext.Provider value={{ detail, reload }}>
      {nested ? null : <AppTitle detail={detail} />}
      {children}
    </AppContext.Provider>
  );
}

export default function AppLayout({ children }: { children: ReactNode }) {
  const { slug } = useParams<{ slug: string }>();
  const load = useCallback(
    () => loadTenantRoute(() => tenantsApi.detail(slug)),
    [slug],
  );
  const { data, error, reload } = usePoll(load, null);

  return (
    <ConsolePage className="gap-8">
      {data?.status === "ok" ? (
        <Loaded detail={data.data} reload={reload}>
          {children}
        </Loaded>
      ) : data?.status === "mfa-required" ? (
        <>
          <ConsoleTitle crumbs={CRUMBS} title="App" />
          <TwoFactorRequired />
        </>
      ) : data?.status === "not-found" ? (
        <>
          <ConsoleTitle crumbs={CRUMBS} title="App not found" />
          <EmptyLine
            label={
              <>
                No app at <span className="font-mono text-xs">{slug}</span> that
                you manage
              </>
            }
            action={
              <Button asChild size="sm" variant="outline">
                <Link href="/apps">All apps</Link>
              </Button>
            }
          />
        </>
      ) : error ? (
        <>
          <ConsoleTitle crumbs={CRUMBS} title="App" />
          <LoadFailure error={error} onRetry={() => void reload()} />
        </>
      ) : (
        <>
          <TitleSkeleton tabs />
          <FactsSkeleton />
        </>
      )}
    </ConsolePage>
  );
}
