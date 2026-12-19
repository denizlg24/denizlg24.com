"use client";

import type { NavItem, PaletteCommand } from "@repo/console/nav";
import { ConsoleShell } from "@repo/console/shell";
import { Toaster } from "@repo/ui/sonner";
import {
  ArrowUpRight,
  CalendarPlus,
  DatabaseBackup,
  Gauge,
  Moon,
  Plus,
  Radar,
  ScrollText,
  Server,
  Settings,
  Siren,
  Sun,
  Wrench,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { Dot } from "@/components/health";
import type { Health } from "@/lib/model";
import { Ago } from "./ago";

const THEME_KEY = "deniz-status-theme";
const STALE_MS = 180_000;
const REFRESH_MS = 60_000;

function ThemeToggle() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    setDark(document.documentElement.classList.contains("dark"));
  }, []);
  return (
    <button
      type="button"
      aria-label={dark ? "Use light theme" : "Use dark theme"}
      title={dark ? "Light theme" : "Dark theme"}
      onClick={() => {
        const next = !dark;
        setDark(next);
        document.documentElement.classList.toggle("dark", next);
        try {
          localStorage.setItem(THEME_KEY, next ? "dark" : "light");
        } catch {}
      }}
      className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface hover:text-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
    >
      {dark ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
    </button>
  );
}

/** Re-reads the server's view each minute while the tab is visible. */
function useAutoRefresh() {
  const router = useRouter();
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible" && navigator.onLine)
        router.refresh();
    };
    const timer = setInterval(refresh, REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [router]);
}

function StaleBanner({ at }: { at: string | null }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  if (now === null) return null;
  const stale = !at || now - Date.parse(at) > STALE_MS;
  if (!stale) return null;
  return (
    <div
      role="status"
      className="flex items-center gap-2 border-b border-status-warning/40 bg-status-warning/10 px-4 py-1.5 text-xs text-accent-strong md:px-8"
    >
      <span className="size-1.5 rounded-full bg-status-warning" aria-hidden />
      Collector stale
      <span className="text-muted-foreground">
        {at ? (
          <>
            last <Ago value={at} suffix />
          </>
        ) : (
          "no snapshot"
        )}
      </span>
    </div>
  );
}

export interface ShellRecords {
  services: { id: string; name: string; group: string; status: Health }[];
  incidents: { id: string; title: string; health: Health }[];
  backups: { id: string; name: string; health: Health }[];
  openIncidents: number;
  downServices: number;
  collectedAt: string | null;
}

export function AdminShell({
  username,
  records,
  children,
}: {
  username: string;
  records: ShellRecords;
  children: ReactNode;
}) {
  useAutoRefresh();

  const nav: NavItem[] = [
    { href: "/admin", label: "Overview", icon: Gauge, match: "exact" },
    {
      href: "/admin/services",
      label: "Services",
      icon: Server,
      badge:
        records.downServices > 0 ? (
          <span className="text-status-critical">{records.downServices}</span>
        ) : undefined,
      keywords: ["health", "metrics"],
    },
    {
      href: "/admin/incidents",
      label: "Incidents",
      icon: Siren,
      badge:
        records.openIncidents > 0 ? (
          <span className="text-status-critical">{records.openIncidents}</span>
        ) : undefined,
    },
    { href: "/admin/maintenance", label: "Maintenance", icon: Wrench },
    { href: "/admin/backups", label: "Backups", icon: DatabaseBackup },
    {
      href: "/admin/sources",
      label: "Sources",
      icon: Radar,
      keywords: ["better stack", "monitors", "heartbeats"],
    },
    { href: "/admin/audit", label: "Audit", icon: ScrollText },
  ];

  const commands: PaletteCommand[] = [
    {
      id: "new-incident",
      label: "New incident",
      group: "Actions",
      icon: <Plus />,
      href: "/admin/incidents/new",
    },
    {
      id: "new-maintenance",
      label: "Schedule maintenance",
      group: "Actions",
      icon: <CalendarPlus />,
      href: "/admin/maintenance/new",
    },
    {
      id: "public",
      label: "Public status page",
      group: "Actions",
      icon: <ArrowUpRight />,
      href: "/",
    },
    ...records.incidents.map((incident) => ({
      id: `incident:${incident.id}`,
      label: incident.title,
      group: "Open incidents",
      icon: <Dot status={incident.health} />,
      keywords: [incident.id],
      href: `/admin/incidents/${encodeURIComponent(incident.id)}`,
    })),
    ...records.services.map((service) => ({
      id: `service:${service.id}`,
      label: service.name,
      group: "Services",
      icon: <Dot status={service.status} />,
      hint: service.group,
      keywords: [service.id, service.group],
      href: `/admin/services/${encodeURIComponent(service.id)}`,
    })),
    ...records.backups.map((backup) => ({
      id: `backup:${backup.id}`,
      label: backup.name,
      group: "Backups",
      icon: <Dot status={backup.health} />,
      keywords: [backup.id],
      href: `/admin/backups/${encodeURIComponent(backup.id)}`,
    })),
  ];

  return (
    <>
      <ConsoleShell
        brand={{
          name: "deniz",
          product: "status",
          href: "/admin",
          mark: (
            <img
              src="/status-icon.png"
              width={18}
              height={18}
              alt=""
              className="size-full rounded-[4px]"
            />
          ),
        }}
        nav={[{ items: nav }]}
        footerNav={[
          { href: "/admin/settings", label: "Settings", icon: Settings },
        ]}
        user={{ name: username }}
        onSignOut={() => {
          window.location.assign("/auth/logout?returnTo=/admin");
        }}
        themeToggle={<ThemeToggle />}
        commands={commands}
        banner={<StaleBanner at={records.collectedAt} />}
        storageKey="deniz-status-sidebar"
      >
        {children}
      </ConsoleShell>
      <Toaster position="bottom-right" />
    </>
  );
}
