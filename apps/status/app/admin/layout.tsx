import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import { ArrowUpRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { type ReactNode, Suspense } from "react";
import { AdminShell } from "@/components/admin/admin-shell";
import { ReloadButton } from "@/components/admin/reload-button";
import { ListPageSkeleton } from "@/components/admin/skeletons";
import {
  adminGate,
  loadBackups,
  loadOpenIncidents,
  loadServices,
  loadSnapshotMeta,
} from "@/lib/admin-data";
import { incidentStateHealth } from "@/lib/admin-rows";
import { authLoginHref } from "@/lib/auth";

export const metadata: Metadata = {
  title: { default: "Admin", template: "%s — status admin" },
  robots: { index: false, follow: false },
  alternates: { canonical: "/admin" },
};

function GateScreen({
  title,
  detail,
  children,
}: {
  title: string;
  detail?: string;
  children?: ReactNode;
}) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-5 px-6 py-24">
      <div className="flex items-center gap-2 text-accent-strong">
        <img
          src="/status-icon.png"
          width={20}
          height={20}
          alt=""
          className="rounded-[4px]"
        />
        <span className="font-calistoga text-lg leading-none">
          deniz <span className="text-accent">status</span>
        </span>
      </div>
      <div className="flex flex-col gap-1.5">
        <h1 className="font-calistoga text-3xl text-accent-strong">{title}</h1>
        {detail ? (
          <p className="font-mono text-xs text-muted-foreground">{detail}</p>
        ) : null}
      </div>
      <div className="flex items-center gap-3">{children}</div>
    </main>
  );
}

function ShellFallback() {
  return (
    <div className="flex min-h-dvh w-full">
      <aside className="hidden w-60 shrink-0 flex-col gap-3 border-r bg-surface/40 p-4 md:flex dark:bg-surface/30">
        <Skeleton className="h-5 w-28" />
        <div className="mt-6 flex flex-col gap-3">
          {Array.from({ length: 7 }, (_, index) => (
            <Skeleton key={index} className="h-4 w-32" />
          ))}
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <ListPageSkeleton />
      </div>
    </div>
  );
}

async function Gate({ children }: { children: ReactNode }) {
  const gate = await adminGate();
  if (gate.kind === "auth-unavailable")
    return (
      <GateScreen title="Authentication unavailable" detail="api.denizlg24.com">
        <ReloadButton />
        <Link
          href="/"
          className="text-xs text-muted-foreground hover:text-accent-strong"
        >
          Status page
        </Link>
      </GateScreen>
    );
  if (gate.kind === "signed-out")
    return (
      <GateScreen title="Sign in">
        <Button asChild size="sm">
          <a href={authLoginHref()}>
            Sign in
            <ArrowUpRight aria-hidden />
          </a>
        </Button>
        <Link
          href="/"
          className="text-xs text-muted-foreground hover:text-accent-strong"
        >
          Status page
        </Link>
      </GateScreen>
    );

  let records: Parameters<typeof AdminShell>[0]["records"];
  try {
    const [services, incidents, backups, snapshot] = await Promise.all([
      loadServices(),
      loadOpenIncidents(),
      loadBackups(),
      loadSnapshotMeta(),
    ]);
    records = {
      services: services.map((service) => ({
        id: service.id,
        name: service.name,
        group: service.group,
        status: service.status,
      })),
      incidents: incidents.map((incident) => ({
        id: incident.id,
        title: incident.title,
        health: incidentStateHealth[incident.state],
      })),
      backups: backups.map((backup) => ({
        id: backup.id,
        name: backup.name,
        health: backup.health,
      })),
      openIncidents: incidents.length,
      downServices: services.filter(
        (service) => service.visible && service.status === "down",
      ).length,
      collectedAt: snapshot.at,
    };
  } catch {
    return (
      <GateScreen
        title="Monitoring store unavailable"
        detail="STATUS_MONGODB_URI"
      >
        <ReloadButton />
      </GateScreen>
    );
  }

  return (
    <AdminShell username={gate.user.username} records={records}>
      {children}
    </AdminShell>
  );
}

// Every admin route reads the session; this tells the prerender that
// request-time rendering, metadata included, is intended.
async function RequestTime() {
  await connection();
  return null;
}

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <Suspense>
        <RequestTime />
      </Suspense>
      <Suspense fallback={<ShellFallback />}>
        <Gate>{children}</Gate>
      </Suspense>
    </>
  );
}
