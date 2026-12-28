"use client";

import {
  type SobraCadence,
  type SobraRecurring,
  type SobraRecurringPatch,
  sobraRecurringFound,
} from "@repo/schemas/sobra";
import { useMutation } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { read, write } from "@/lib/client/api";
import { shortAndYear } from "@/lib/client/dates";
import { euros } from "@/lib/client/money";
import { useMe, useRecurring } from "@/lib/client/queries";
import { BillForm, CADENCES } from "./bill-form";
import { BudgetTabs } from "./budget-tabs";
import { Figures } from "./figures";
import {
  AddButton,
  Button,
  Chip,
  Empty,
  Failure,
  Field,
  SectionHead,
  Waiting,
} from "./ui";

type SortKey = "name" | "date" | "amount";

const every = (cadence: SobraCadence) =>
  CADENCES.find(({ value }) => value === cadence)?.label ?? cadence;
const often = (cadence: SobraCadence) =>
  CADENCES.find(({ value }) => value === cadence)?.often ?? cadence;

export function Bills({ today }: { today: string }) {
  const me = useMe().data;
  const currency = me?.currency ?? "EUR";
  const { data, error, refetch } = useRecurring();
  const params = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  const [direction, setDirection] = useState<"out" | "in">("out");
  const [sort, setSort] = useState<{ key: SortKey; up: boolean }>({
    key: "date",
    up: true,
  });
  const [open, setOpen] = useState<SobraRecurring | "new" | null>(null);
  const change = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: SobraRecurringPatch }) =>
      write(`recurring/${id}`, "PATCH", patch),
  });
  const find = useMutation({
    mutationFn: () =>
      read("recurring/find", sobraRecurringFound, { method: "POST" }),
  });

  if (!data) {
    return (
      <>
        <h1 className="sr-only">Bills</h1>
        <BudgetTabs />
        <Waiting error={error} retry={() => void refetch()} />
      </>
    );
  }

  const suggested = data.items.filter((item) => item.status === "suggested");
  const kept = data.items.filter(
    (item) => item.status !== "suggested" && item.direction === direction,
  );
  const wanted = q.trim().toLowerCase();
  const size = (item: SobraRecurring) => item.baseMinor ?? item.amountMinor;
  const shown = kept
    .filter((item) =>
      `${item.name} ${item.category?.name ?? ""}`
        .toLowerCase()
        .includes(wanted),
    )
    .toSorted((one, other) => {
      const order =
        sort.key === "name"
          ? one.name.localeCompare(other.name)
          : sort.key === "amount"
            ? size(one) - size(other)
            : (one.nextDate ?? "9999").localeCompare(other.nextDate ?? "9999");
      return sort.up ? order : -order;
    });
  const total =
    direction === "out" ? data.monthlyOutMinor : data.monthlyInMinor;
  const money = (item: SobraRecurring) =>
    euros(item.amountMinor, item.currency, { cents: true });
  const next = (item: SobraRecurring) =>
    item.status === "paused"
      ? "Paused"
      : item.nextDate
        ? shortAndYear(item.nextDate, today)
        : "Ended";
  const cell = "border-b border-line py-3 pr-4";
  const head = (key: SortKey, label: string, className: string) => (
    <th
      scope="col"
      aria-sort={
        sort.key === key ? (sort.up ? "ascending" : "descending") : "none"
      }
      className={`border-b border-before ${className}`}
    >
      <button
        type="button"
        className={`min-h-11 font-semibold ${sort.key === key ? "underline decoration-before underline-offset-4" : ""}`}
        onClick={() =>
          setSort({ key, up: sort.key === key ? !sort.up : key !== "amount" })
        }
      >
        {label}
      </button>
    </th>
  );

  return (
    <>
      <h1 className="sr-only">Bills</h1>
      <BudgetTabs>
        <AddButton what="bill" onClick={() => setOpen("new")} />
      </BudgetTabs>
      <div className="flex flex-col gap-8">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div>
            <p className="text-[clamp(44px,13.4vw,64px)] leading-none font-semibold tracking-[-0.035em]">
              {euros(total, currency)}
            </p>
            <p className="mt-2 text-[17px] font-medium">
              {direction === "out" ? "a month in bills" : "a month coming in"}
            </p>
            <p role="status" className="mt-2 text-muted empty:hidden">
              {find.isPending
                ? "Looking through your payments"
                : find.data?.found === 0
                  ? "Nothing new found"
                  : null}
            </p>
            <Failure error={find.error} />
          </div>
          <Button onClick={() => find.mutate()} disabled={find.isPending}>
            Find bills
          </Button>
        </div>

        {suggested.length === 0 ? null : (
          <section>
            <SectionHead title="Found in your payments" />
            <ul>
              {suggested.map((item) => (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-t border-line py-2.5 last:border-b"
                >
                  <span>
                    <span className="font-semibold">{item.name}</span>
                    <span className="block text-sm text-muted">
                      {money(item)}, {often(item.cadence)}
                      {item.salary
                        ? ", salary"
                        : item.direction === "in"
                          ? ", money in"
                          : ""}
                    </span>
                  </span>
                  <span className="flex items-center gap-5">
                    <Button
                      kind="quiet"
                      disabled={change.isPending}
                      onClick={() =>
                        change.mutate({
                          id: item.id,
                          patch: { status: "dismissed" },
                        })
                      }
                    >
                      Dismiss
                    </Button>
                    <Button
                      disabled={change.isPending}
                      onClick={() =>
                        change.mutate({
                          id: item.id,
                          patch: { status: "active" },
                        })
                      }
                    >
                      {item.direction === "in" ? "Confirm" : "It is a bill"}
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
            <Failure error={change.error} />
          </section>
        )}

        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Search" className="flex-[1_1_220px] md:max-w-sm">
              <input
                type="search"
                className="control"
                placeholder="Name or category"
                value={q}
                onChange={(event) => setQ(event.target.value)}
              />
            </Field>
            <div className="flex gap-2">
              <Chip
                pressed={direction === "out"}
                onClick={() => setDirection("out")}
              >
                Bills
              </Chip>
              <Chip
                pressed={direction === "in"}
                onClick={() => setDirection("in")}
              >
                Money in
              </Chip>
            </div>
          </div>
          {shown.length === 0 ? (
            <Empty
              action={
                wanted ? (
                  <Button onClick={() => setQ("")}>Clear</Button>
                ) : (
                  <Button kind="primary" onClick={() => setOpen("new")}>
                    Add one
                  </Button>
                )
              }
            >
              {wanted
                ? "Nothing matches"
                : direction === "out"
                  ? "No bills yet"
                  : "No money in yet"}
            </Empty>
          ) : (
            <>
              <table className="hidden w-full table-fixed border-separate border-spacing-0 md:table">
                <thead className="text-left text-sm">
                  <tr>
                    {head("name", "Name", "w-[30%]")}
                    <th
                      scope="col"
                      className="w-[14%] border-b border-before font-semibold"
                    >
                      Every
                    </th>
                    {head("date", "Next", "w-[14%]")}
                    <th
                      scope="col"
                      className="w-[14%] border-b border-before font-semibold"
                    >
                      Last paid
                    </th>
                    <th
                      scope="col"
                      className="border-b border-before font-semibold"
                    >
                      Category
                    </th>
                    {head("amount", "Amount", "w-[13%] text-right")}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((item) => (
                    <tr
                      key={item.id}
                      className={`group relative ${item.status === "paused" ? "text-muted" : ""}`}
                    >
                      <th scope="row" className={`${cell} truncate text-left`}>
                        <button
                          type="button"
                          onClick={() => setOpen(item)}
                          className="max-w-full truncate align-bottom font-semibold decoration-before underline-offset-[3px] group-hover:underline after:absolute after:inset-0"
                        >
                          {item.name}
                        </button>
                        {item.salary ? (
                          <span className="ml-2 text-sm text-muted">
                            Salary
                          </span>
                        ) : null}
                      </th>
                      <td className={cell}>{every(item.cadence)}</td>
                      <td className={cell}>{next(item)}</td>
                      <td className={`${cell} text-muted`}>
                        {item.lastPaidDate
                          ? shortAndYear(item.lastPaidDate, today)
                          : "–"}
                      </td>
                      <td className={`${cell} truncate`}>
                        {item.category?.name ?? "–"}
                      </td>
                      <td
                        className={`border-b border-line py-3 text-right font-semibold`}
                      >
                        <Figures>{money(item)}</Figures>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <ul className="border-t border-line md:hidden">
                {shown.map((item) => (
                  <li key={item.id} className="border-b border-line">
                    <button
                      type="button"
                      onClick={() => setOpen(item)}
                      className={`flex w-full items-start justify-between gap-3 py-2.5 text-left ${item.status === "paused" ? "text-muted" : ""}`}
                    >
                      <span className="font-semibold">
                        {item.name}
                        <span className="block text-sm font-normal text-muted">
                          {next(item)}, {often(item.cadence)}
                          {item.salary ? ", salary" : ""}
                          {item.category && !item.salary
                            ? `, ${item.category.name}`
                            : ""}
                        </span>
                      </span>
                      <span className="shrink-0 font-semibold">
                        <Figures>{money(item)}</Figures>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      </div>
      {open ? (
        <BillForm
          bill={open === "new" ? undefined : open}
          direction={direction}
          currency={currency}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}
