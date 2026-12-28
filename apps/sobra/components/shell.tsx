"use client";

import { QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { monthName, when } from "@/lib/client/dates";
import { refreshPush } from "@/lib/client/push";
import {
  makeClient,
  resettle,
  useAccounts,
  useMe,
  useOverview,
} from "@/lib/client/queries";
import { useHydrated } from "@/lib/client/use-hydrated";

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(makeClient);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const PLACES = [
  { href: "/", label: "Overview", also: [] },
  { href: "/spending", label: "Spending", also: ["/check"] },
  { href: "/budgets", label: "Budgets", also: [] },
  { href: "/accounts", label: "Accounts", also: ["/connect"] },
  { href: "/family", label: "Family", also: [] },
] as const;

const TITLES: Record<string, string> = {
  "/check": "To check",
  "/connect": "Connect a bank",
  "/settings": "Settings",
  "/alerts": "Alerts",
};

function isHere(pathname: string, place: (typeof PLACES)[number]): boolean {
  return [place.href, ...place.also].some(
    (href) =>
      pathname === href || (href !== "/" && pathname.startsWith(`${href}/`)),
  );
}

/** Goes bold on the tap, not when the page arrives. */
function PlaceLabel({ here, label }: { here: boolean; label: string }) {
  const { pending } = useLinkStatus();
  return (
    <span className={here || pending ? "font-bold text-ink" : "font-medium"}>
      {label}
    </span>
  );
}

function Places({ className }: { className: string }) {
  const pathname = usePathname();
  return PLACES.map((place) => {
    const here = isHere(pathname, place);
    return (
      <Link
        key={place.href}
        href={place.href}
        aria-current={here ? "page" : undefined}
        className={`flex items-center text-muted hover:text-ink ${className}`}
      >
        <PlaceLabel here={here} label={place.label} />
      </Link>
    );
  });
}

function SyncStatus() {
  const { data } = useAccounts();
  const client = useQueryClient();
  const hydrated = useHydrated();
  const syncing = data?.connections.some((bank) => bank.syncing) ?? false;
  const was = useRef(syncing);
  useEffect(() => {
    if (was.current && !syncing) resettle(client);
    was.current = syncing;
  }, [syncing, client]);

  if (!data) return null;
  const count = data.accounts.filter((account) => !account.hidden).length;
  if (count === 0 && data.connections.length === 0) return null;
  const ended = data.connections.filter(
    (bank) => bank.status === "expiring" || bank.status === "expired",
  ).length;
  const accounts = `${count} account${count === 1 ? "" : "s"}`;
  const synced = data.connections
    .flatMap((bank) => bank.syncedAt ?? [])
    .sort()[0];
  if (ended > 0) {
    return (
      <Link href="/accounts" className="font-medium text-over hover:underline">
        Renew {ended === 1 ? "a bank" : `${ended} banks`}
      </Link>
    );
  }
  return (
    <Link href="/accounts" className="text-muted hover:text-ink">
      <span className="hidden lg:inline">{accounts}</span>
      {syncing ? (
        <span>
          <span className="hidden lg:inline">, syncing</span>
          <span className="lg:hidden">Syncing</span>
        </span>
      ) : synced ? (
        <span className={hydrated ? "" : "invisible"}>
          <span className="hidden lg:inline">, synced </span>
          <span className="lg:hidden">Synced </span>
          {hydrated ? when(synced) : "00:00"}
        </span>
      ) : (
        <span className="lg:hidden">{accounts}</span>
      )}
    </Link>
  );
}

function PhoneTitle() {
  const pathname = usePathname();
  const overview = useOverview(pathname === "/");
  if (pathname === "/") {
    return overview.data ? monthName(overview.data.period) : "Overview";
  }
  return (
    TITLES[pathname] ??
    PLACES.find((place) => isHere(pathname, place))?.label ??
    "Sobra"
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { data: me } = useMe();
  useEffect(() => {
    refreshPush().catch((error: unknown) => {
      console.warn("[push] could not refresh this browser", error);
    });
  }, []);
  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-20 focus:bg-ground focus:p-3"
      >
        Skip to the page
      </a>
      <header className="md:border-b md:border-line">
        <div className="wrap flex items-center gap-x-5 pt-[max(8px,env(safe-area-inset-top))] pb-1 md:py-3">
          <nav aria-label="Main" className="mr-auto hidden gap-[26px] md:flex">
            <Places className="min-h-11" />
          </nav>
          <p className="mr-auto text-[15px] font-bold md:hidden">
            <PhoneTitle />
          </p>
          <div className="flex shrink-0 items-center gap-x-4 text-[15px] md:gap-x-5 md:text-sm">
            <SyncStatus />
            <Link
              href="/alerts"
              className="flex min-h-11 items-center text-muted hover:text-ink"
            >
              Alerts
              {me && me.unreadAlerts > 0 ? (
                <span className="ml-1 font-bold text-over">
                  {me.unreadAlerts}
                  <span className="sr-only"> new</span>
                </span>
              ) : null}
            </Link>
            <Link
              href="/settings"
              aria-label={`${me?.name ?? "Your"} settings`}
              className="grid size-9 place-items-center rounded-full bg-track text-[15px] font-bold md:size-11 md:text-base"
            >
              {me?.name.trim().charAt(0).toUpperCase()}
            </Link>
          </div>
        </div>
      </header>
      <main
        id="main"
        className="wrap pt-3 pb-[calc(54px+env(safe-area-inset-bottom)+36px)] md:pt-[30px] md:pb-14"
      >
        {children}
      </main>
      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-10 flex justify-between border-t border-line bg-ground px-1.5 min-[380px]:px-3 pb-[env(safe-area-inset-bottom)] text-sm md:hidden"
      >
        <Places className="min-h-[54px] justify-center px-1" />
      </nav>
    </>
  );
}
