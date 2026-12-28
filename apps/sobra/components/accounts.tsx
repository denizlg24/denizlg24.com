"use client";

import {
  type SobraAccount,
  type SobraAccountPatch,
  type SobraConnection,
  type SobraSyncResult,
  sobraSyncResult,
} from "@repo/schemas/sobra";
import { useMutation } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

import { read, write } from "@/lib/client/api";
import { instantDate, longDate, when } from "@/lib/client/dates";
import { euros } from "@/lib/client/money";
import { useAccounts, useMe } from "@/lib/client/queries";
import { useHydrated } from "@/lib/client/use-hydrated";
import { AccountDialog, AddAccount, DisconnectDialog } from "./account-dialogs";
import { goToBank } from "./bank-picker";
import { buttonClass } from "./button-class";
import { Figures } from "./figures";
import { Button, Empty, Failure, SectionHead, Switch, Waiting } from "./ui";

const OUTCOMES: Record<
  string,
  { text: string; bad: boolean; unlinked?: true }
> = {
  connected: { text: "Bank connected", bad: false },
  cancelled: { text: "Nothing was connected", bad: true },
  no_accounts: {
    text: "Enable Banking has no linked account at that bank",
    bad: true,
    unlinked: true,
  },
  failed: { text: "The bank did not connect. Try again", bad: true },
};
/** How long to keep looking for a new bank's first sync to begin. */
const SETTLING = 20_000;

type Open =
  | { kind: "add" }
  | { kind: "account"; account: SobraAccount }
  | { kind: "disconnect"; connection: SobraConnection };

function syncText(result: SobraSyncResult): string {
  const parts = [
    result.added > 0
      ? `${result.added} new payment${result.added === 1 ? "" : "s"}`
      : result.synced > 0
        ? "Nothing new"
        : null,
    result.waiting > 0 ? "a bank will not answer again today" : null,
    result.failed > 0 ? "a bank did not answer" : null,
  ].filter((part) => part !== null);
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function Accounts() {
  const params = useSearchParams();
  const [outcome] = useState(() => OUTCOMES[params.get("bank") ?? ""] ?? null);
  const [settling, setSettling] = useState(outcome?.bad === false);
  const [open, setOpen] = useState<Open | null>(null);
  const currency = useMe().data?.currency ?? "EUR";
  const { data, error, refetch } = useAccounts(settling);

  // The outcome is told once, not again on every reload.
  useEffect(() => {
    if (window.location.search) {
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, []);
  useEffect(() => {
    if (!settling) return;
    const timer = window.setTimeout(() => setSettling(false), SETTLING);
    return () => window.clearTimeout(timer);
  }, [settling]);

  const sync = useMutation({
    mutationFn: () =>
      read("accounts/sync", sobraSyncResult, { method: "POST" }),
  });
  const close = () => setOpen(null);

  if (!data) return <Waiting error={error} retry={() => void refetch()} />;
  const shown = data.accounts.filter((account) => !account.hidden);
  const hidden = data.accounts.filter((account) => account.hidden);
  const loose = shown.filter((account) => account.connectionId === null);
  const syncing =
    sync.isPending || data.connections.some((bank) => bank.syncing);
  const row = (account: SobraAccount) => (
    <AccountRow
      key={account.id}
      account={account}
      currency={currency}
      onEdit={() => setOpen({ kind: "account", account })}
    />
  );

  return (
    <div className="flex max-w-4xl flex-col gap-9">
      {outcome ? (
        <p
          role="status"
          className={`-mb-4 text-[17px] font-semibold ${outcome.bad ? "text-over" : ""}`}
        >
          {outcome.text}
          {outcome.unlinked ? (
            <Link
              href="/connect"
              className="ml-4 text-ink underline decoration-before underline-offset-[3px] hover:decoration-ink"
            >
              Link it
            </Link>
          ) : null}
        </p>
      ) : null}
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
        <div>
          <h1 className="text-[15px] text-muted max-md:sr-only">Accounts</h1>
          <p className="text-[clamp(52px,17vw,64px)] leading-none font-semibold tracking-[-0.035em] md:mt-1.5">
            {euros(data.totalMinor, currency)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {data.canConnect ? (
            <Link
              href="/connect"
              className={buttonClass(
                data.connections.length === 0 ? "primary" : "secondary",
              )}
            >
              Connect a bank
            </Link>
          ) : null}
          {data.connections.length > 0 ? (
            <Button onClick={() => sync.mutate()} disabled={syncing}>
              {syncing ? "Syncing" : "Sync now"}
            </Button>
          ) : null}
          <Button kind="quiet" onClick={() => setOpen({ kind: "add" })}>
            Add cash account
          </Button>
        </div>
      </div>
      <div aria-live="polite" className="-mt-5 empty:hidden">
        {sync.data && !syncing ? (
          <p className="font-medium">{syncText(sync.data)}</p>
        ) : null}
        <Failure error={sync.error} />
      </div>

      {data.accounts.length === 0 && data.connections.length === 0 ? (
        <Empty>No accounts yet</Empty>
      ) : null}
      {data.connections.map((connection) => (
        <Connection
          key={connection.id}
          connection={connection}
          onDisconnect={() => setOpen({ kind: "disconnect", connection })}
        >
          {shown
            .filter((account) => account.connectionId === connection.id)
            .map(row)}
        </Connection>
      ))}
      {loose.length === 0 ? null : (
        <section>
          <SectionHead title="Cash and others" />
          <ul>{loose.map(row)}</ul>
        </section>
      )}
      {hidden.length === 0 ? null : (
        <section>
          <SectionHead title="Hidden" />
          <ul>
            {hidden.map((account) => (
              <Hidden key={account.id} account={account} />
            ))}
          </ul>
        </section>
      )}

      {open?.kind === "add" ? (
        <AddAccount currency={currency} onClose={close} />
      ) : open?.kind === "account" ? (
        <AccountDialog account={open.account} onClose={close} />
      ) : open?.kind === "disconnect" ? (
        <DisconnectDialog connection={open.connection} onClose={close} />
      ) : null}
    </div>
  );
}

function Connection({
  connection,
  onDisconnect,
  children,
}: {
  connection: SobraConnection;
  onDisconnect: () => void;
  children: React.ReactNode;
}) {
  const hydrated = useHydrated();
  const renew = useMutation({
    mutationFn: () => goToBank(connection.bank, connection.country),
    meta: { quiet: true },
  });
  const { status, accessUntil, syncedAt } = connection;
  const ending = status === "expiring" || status === "expired";
  // A bank can end access before the day it was given until.
  const ended = accessUntil && Date.parse(accessUntil) <= Date.now();
  const until =
    accessUntil && hydrated ? longDate(instantDate(accessUntil)) : "";
  return (
    <section>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
        <div className="flex items-center gap-3">
          {connection.logoUrl ? (
            <img
              src={connection.logoUrl}
              alt=""
              className="size-8 shrink-0 object-contain"
            />
          ) : null}
          <div>
            <h2 className="text-[19px] font-bold">{connection.bank}</h2>
            <p className="min-h-5 text-sm text-muted">
              {connection.syncing
                ? "Syncing"
                : syncedAt && hydrated
                  ? `Synced ${when(syncedAt)}`
                  : ""}
              {!hydrated ? null : status === "expired" ? (
                <span className="font-medium text-over">
                  {syncedAt ? ", " : ""}
                  {ended ? `access ended ${until}` : "access ended"}
                </span>
              ) : status === "expiring" ? (
                <span className="font-medium text-over">
                  {syncedAt ? ", " : ""}access ends {until}
                </span>
              ) : status === "failing" ? (
                <span className="font-medium text-over">
                  {syncedAt ? ", " : ""}the bank is not answering
                </span>
              ) : until ? (
                `, access until ${until}`
              ) : null}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-5">
          {ending ? (
            <Button
              kind="primary"
              onClick={() => renew.mutate()}
              disabled={renew.isPending}
            >
              Renew
            </Button>
          ) : null}
          <Button kind="quiet" onClick={onDisconnect}>
            Disconnect
          </Button>
        </div>
      </div>
      <Failure error={renew.error} />
      <ul>{children}</ul>
    </section>
  );
}

const edit = (id: string, patch: SobraAccountPatch) =>
  write(`accounts/${id}`, "PATCH", patch);

function AccountRow({
  account,
  currency,
  onEdit,
}: {
  account: SobraAccount;
  currency: string;
  onEdit: () => void;
}) {
  const share = useMutation({
    mutationFn: (shared: boolean) => edit(account.id, { shared }),
  });
  const shared = share.isPending ? share.variables : account.shared;
  const own =
    account.balanceMinor === null
      ? "–"
      : euros(account.balanceMinor, account.currency, { cents: true });
  return (
    <li className="border-t border-line py-2 last:border-b md:grid md:grid-cols-[1fr_1fr_auto] md:items-center md:gap-8">
      <div className="flex min-h-11 items-center justify-between gap-4 md:contents">
        <button
          type="button"
          onClick={onEdit}
          aria-label={`Edit ${account.name}`}
          className="min-h-11 truncate text-left text-[17px] font-semibold underline decoration-line underline-offset-4 hover:decoration-ink"
        >
          {account.name}
        </button>
        <p className="shrink-0 text-right text-[17px] font-semibold">
          <Figures>{own}</Figures>{" "}
          {account.currency !== currency && account.baseMinor !== null ? (
            <span className="block text-sm font-normal text-muted">
              <Figures>
                {euros(account.baseMinor, currency, { cents: true })}
              </Figures>
            </span>
          ) : null}
        </p>
      </div>
      <div className="text-[15px] md:w-[270px] [&_span]:font-normal">
        <Switch
          label="Family can see the balance"
          checked={shared}
          onChange={(next) => share.mutate(next)}
        />
      </div>
      <Failure error={share.error} />
    </li>
  );
}

function Hidden({ account }: { account: SobraAccount }) {
  const show = useMutation({
    mutationFn: () => edit(account.id, { hidden: false }),
  });
  return (
    <li className="flex items-center justify-between gap-4 border-t border-line py-1.5 text-muted last:border-b">
      <span className="truncate">{account.name}</span>
      <Button
        kind="quiet"
        className="text-ink"
        disabled={show.isPending}
        onClick={() => show.mutate()}
        aria-label={`Show ${account.name}`}
      >
        Show
      </Button>
    </li>
  );
}
