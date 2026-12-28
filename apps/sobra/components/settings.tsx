"use client";

import type { SobraMe, SobraMePatch } from "@repo/schemas/sobra";
import { useMutation } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";

import { write } from "@/lib/client/api";
import { currencyOptions } from "@/lib/client/currencies";
import {
  type PushState,
  pushState,
  turnOffPush,
  turnOnPush,
} from "@/lib/client/push";
import { useMe } from "@/lib/client/queries";
import { BankRequests } from "./bank-requests";
import { Button, Failure, Field, Switch, Waiting } from "./ui";

export function Settings({ signOutHref }: { signOutHref: string }) {
  const { data, error, refetch } = useMe();
  if (!data) return <Waiting error={error} retry={() => void refetch()} />;
  return <SettingsForm me={data} signOutHref={signOutHref} />;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-x-10 gap-y-3 border-t border-line py-6 md:grid-cols-[200px_1fr]">
      <h2 className="text-[19px] font-bold">{title}</h2>
      <div className="grid max-w-md gap-4">{children}</div>
    </section>
  );
}

function SettingsForm({
  me,
  signOutHref,
}: {
  me: SobraMe;
  signOutHref: string;
}) {
  const [name, setName] = useState(me.name);
  const edit = useMutation({
    mutationFn: (patch: SobraMePatch) => write("me", "PATCH", patch),
  });
  // Shows the answer on the tap; the next read settles it.
  const asked = edit.isPending ? edit.variables : {};
  const shown = {
    ...me,
    ...asked,
    notifications: { ...me.notifications, ...asked.notifications },
  };
  const signOut = useMutation({
    mutationFn: async () => {
      // This browser's alerts go with the person. Signing out matters more.
      await turnOffPush().catch((error: unknown) => {
        console.warn("[push] could not forget this browser", error);
      });
      window.location.assign(signOutHref);
    },
    meta: { quiet: true },
  });
  const notify = (
    key: keyof SobraMe["notifications"],
    label: string,
  ): ReactNode => (
    <Switch
      label={label}
      checked={shown.notifications[key]}
      onChange={(on) => edit.mutate({ notifications: { [key]: on } })}
    />
  );
  const { monthStart } = shown;

  return (
    <div className="max-w-3xl">
      <h1 className="mb-6 text-[26px] font-bold tracking-[-0.02em] max-md:sr-only">
        Settings
      </h1>
      <Section title="You">
        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) edit.mutate({ name: name.trim() });
          }}
        >
          <Field label="Name" className="flex-1">
            <input
              className="control"
              autoComplete="given-name"
              maxLength={60}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          {name.trim() && name.trim() !== me.name ? (
            <Button type="submit" disabled={edit.isPending}>
              Save
            </Button>
          ) : null}
        </form>
      </Section>
      <Section title="Money">
        <Field label="Currency">
          <select
            className="control"
            value={shown.currency}
            onChange={(event) => edit.mutate({ currency: event.target.value })}
          >
            {currencyOptions(shown.currency).map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Month starts on">
          <select
            className="control"
            value={monthStart.kind === "payday" ? "payday" : monthStart.day}
            onChange={(event) =>
              edit.mutate({
                monthStart:
                  event.target.value === "payday"
                    ? { kind: "payday" }
                    : { kind: "day", day: Number(event.target.value) },
              })
            }
          >
            {me.salaryKnown || monthStart.kind === "payday" ? (
              <option value="payday">Payday</option>
            ) : null}
            {Array.from({ length: 28 }, (_, index) => (
              <option key={index} value={index + 1}>
                Day {index + 1}
              </option>
            ))}
          </select>
        </Field>
      </Section>
      <Section title="Family">
        <Switch
          label="Show my family what is left"
          checked={shown.shareLeft}
          onChange={(shareLeft) => edit.mutate({ shareLeft })}
        />
      </Section>
      <Section title="Notifications">
        {notify("budgets", "Budgets")}
        {notify("bills", "Bills")}
        {notify("banks", "Banks")}
        <ThisBrowser />
      </Section>
      {me.owner ? (
        <Section title="Bank access">
          <BankRequests />
        </Section>
      ) : null}
      <div className="flex flex-wrap items-center gap-5 border-t border-line pt-6">
        <Button onClick={() => signOut.mutate()} disabled={signOut.isPending}>
          Sign out
        </Button>
        <Failure error={edit.error} />
      </div>
    </div>
  );
}

const NOTES: Record<PushState, string | undefined> = {
  on: undefined,
  off: undefined,
  blocked: "Blocked in the browser’s settings",
  unavailable: "Not available in this browser",
};

function ThisBrowser() {
  const [state, setState] = useState<PushState | null>(null);
  useEffect(() => {
    pushState().then(setState, () => setState("unavailable"));
  }, []);
  const change = useMutation({
    mutationFn: async (on: boolean): Promise<PushState> => {
      if (on) return turnOnPush();
      await turnOffPush();
      return "off";
    },
    onSuccess: setState,
    meta: { quiet: true },
  });
  return (
    <div>
      <Switch
        label="On this device"
        note={state ? NOTES[state] : undefined}
        checked={change.isPending ? change.variables : state === "on"}
        disabled={
          state === null ||
          state === "blocked" ||
          state === "unavailable" ||
          change.isPending
        }
        onChange={(on) => change.mutate(on)}
      />
      <Failure error={change.error} />
    </div>
  );
}
