"use client";

import type { SobraBudgetStatus } from "@repo/schemas/sobra";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { monthName, shortDate } from "@/lib/client/dates";
import { against, euros, isOver, plain } from "@/lib/client/money";
import { useBudget, useMe } from "@/lib/client/queries";
import { BudgetForm } from "./budget-form";
import { Figures } from "./figures";
import { Meter } from "./meter";
import { BackIcon, Button, SectionHead, Waiting } from "./ui";

export function BudgetDetail({ id }: { id: string }) {
  const currency = useMe().data?.currency ?? "EUR";
  const [gone, setGone] = useState(false);
  const { data, error, refetch } = useBudget(id, !gone);
  const [editing, setEditing] = useState(false);
  const router = useRouter();
  if (!data) return <Waiting error={error} retry={() => void refetch()} />;

  const { budget, period, shops, bills } = data;
  const show = (minor: number) => euros(minor, currency);
  const cents = (minor: number) => euros(minor, currency, { cents: true });
  const forecast = against(
    budget.forecastMinor,
    budget.availableMinor,
    currency,
  );
  const over = isOver(budget.afterBillsMinor);
  const covers = budget.categories.map((category) => category.name).join(", ");
  const cell = "border-b border-line py-[11px]";

  return (
    <>
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-1.5">
          <Link
            href="/budgets"
            aria-label="Budgets"
            className="-ml-3 grid size-12 shrink-0 place-items-center"
          >
            <BackIcon />
          </Link>
          <h1 className="text-[22px] font-bold">{budget.name}</h1>
        </div>
        <Button onClick={() => setEditing(true)}>Edit</Button>
      </div>
      <div className="mt-3 flex flex-col gap-x-14 gap-y-8 lg:flex-row">
        <div className="flex flex-col gap-8 lg:flex-[1.3]">
          <section>
            <p
              className={`text-[clamp(56px,17vw,68px)] leading-none font-semibold tracking-[-0.04em] ${over ? "text-over" : ""}`}
            >
              {show(Math.abs(budget.afterBillsMinor))}
            </p>
            <p className="mt-2 mb-4 text-[17px] font-medium">
              {over ? "short after bills on" : "after bills from"}{" "}
              {show(budget.availableMinor)},{" "}
              <span className={forecast.over ? "text-over" : ""}>
                forecast {forecast.text}
              </span>
            </p>
            <Meter
              spentMinor={budget.spentMinor}
              availableMinor={budget.availableMinor}
              today={period.day / period.days}
              thick
            />
            <dl className="mt-4 flex flex-wrap gap-x-7 gap-y-1 text-[15px]">
              <Fact name="Spent" value={show(budget.spentMinor)} />
              {budget.billsMinor > 0 ? (
                <Fact name="Bills to come" value={show(budget.billsMinor)} />
              ) : null}
              {budget.carryMinor === 0 ? null : (
                <Fact name="Carried over" value={show(budget.carryMinor)} />
              )}
              {covers === budget.name ? null : (
                <Fact name="Covers" value={covers} />
              )}
            </dl>
          </section>
          <SixMonths budget={budget} currency={currency} />
        </div>
        <div className="flex flex-col gap-8 lg:flex-1">
          <section>
            <SectionHead title="Shops">
              <Link
                href={`/spending?budget=${budget.id}`}
                className="text-sm font-medium underline decoration-before underline-offset-[3px] hover:decoration-ink"
              >
                All payments
              </Link>
            </SectionHead>
            {shops.length === 0 ? (
              <p className="border-t border-line py-[11px] text-muted">
                Nothing spent this month
              </p>
            ) : (
              <table className="w-full border-separate border-spacing-0">
                <thead className="text-sm text-muted">
                  <tr>
                    <th
                      scope="col"
                      className="border-b border-line py-2 text-left font-medium"
                    >
                      Shop
                    </th>
                    <th
                      scope="col"
                      className="border-b border-line whitespace-nowrap py-2 pl-3 text-right font-medium"
                    >
                      Visits
                    </th>
                    <th
                      scope="col"
                      className="w-[34%] border-b border-line py-2 text-right font-medium"
                    >
                      Spent
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shops.map((shop) => (
                    <tr key={shop.shop} className="group relative">
                      <th scope="row" className={`${cell} pr-3 text-left`}>
                        <Link
                          href={`/spending?budget=${budget.id}&q=${encodeURIComponent(shop.shop)}`}
                          className="font-semibold decoration-before underline-offset-[3px] group-hover:underline after:absolute after:inset-0"
                        >
                          {shop.shop}
                        </Link>
                      </th>
                      <td className={`${cell} text-right tabular-nums`}>
                        {shop.visits}
                      </td>
                      <td className={`${cell} text-right font-semibold`}>
                        <Figures>{cents(shop.spentMinor)}</Figures>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          {bills.length === 0 ? null : (
            <section>
              <SectionHead title="Bills to come" />
              <ul>
                {bills.map((bill) => (
                  <li
                    key={`${bill.id}${bill.date}`}
                    className="flex gap-3.5 border-t border-line py-[11px]"
                  >
                    <span className="w-[50px] shrink-0 text-muted">
                      {shortDate(bill.date)}
                    </span>
                    <span className="flex-1 font-medium">{bill.name}</span>
                    <span className="font-semibold">
                      <Figures>{cents(bill.amountMinor)}</Figures>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
      {editing ? (
        <BudgetForm
          budget={budget}
          currency={currency}
          onClose={() => setEditing(false)}
          onDeleted={() => {
            setGone(true);
            router.replace("/budgets");
          }}
        />
      ) : null}
    </>
  );
}

function Fact({ name, value }: { name: string; value: string }) {
  return (
    <div className="flex gap-1.5">
      <dt className="text-muted">{name}</dt>
      <dd className="font-medium">{value}</dd>
    </div>
  );
}

/** Whole months in grey, this one in colour with what it is heading for. */
function SixMonths({
  budget,
  currency,
}: {
  budget: SobraBudgetStatus;
  currency: string;
}) {
  const { months, availableMinor, forecastMinor, spentMinor } = budget;
  const top =
    Math.max(
      1,
      availableMinor,
      forecastMinor,
      ...months.map((month) => month.spentMinor),
    ) * 1.14;
  const share = (minor: number) => (Math.max(0, minor) / top) * 100;
  const over = forecastMinor > availableMinor;
  const rising = forecastMinor > spentMinor;
  return (
    <section>
      <SectionHead title="Six months">
        <span className="flex items-center gap-2 text-sm text-muted">
          <i className="w-[18px] border-t border-ink opacity-55" />
          Budget {euros(availableMinor, currency)}
        </span>
      </SectionHead>
      <div className="relative flex h-[190px] items-end border-b border-before md:h-[230px]">
        <span
          className="absolute inset-x-0 h-px bg-ink opacity-55"
          style={{ bottom: `${share(availableMinor)}%` }}
        />
        {months.map((month, index) => {
          const now = index === months.length - 1;
          const label = now && rising ? forecastMinor : month.spentMinor;
          const height = share(month.spentMinor);
          return (
            <Link
              key={month.start}
              href={`/spending?period=custom&from=${month.start}&to=${month.end}&budget=${budget.id}`}
              aria-label={`${monthName(month)}: ${euros(month.spentMinor, currency)}${now && rising ? `, forecast ${euros(forecastMinor, currency)}` : ""}`}
              className="group relative h-full flex-1"
            >
              {now && rising ? (
                <span
                  className={`absolute left-1/2 w-11 max-w-[84%] -translate-x-1/2 rounded-t-[4px] border-2 border-b-0 border-dashed md:w-14 ${over ? "border-over" : "border-primary"}`}
                  style={{
                    bottom: `${height}%`,
                    height: `${share(forecastMinor) - height}%`,
                  }}
                />
              ) : null}
              <span
                className={`absolute bottom-0 left-1/2 w-11 max-w-[84%] -translate-x-1/2 group-hover:opacity-85 md:w-14 ${now ? "bg-primary" : "bg-before"} ${now && rising ? "" : "rounded-t-[4px]"}`}
                style={{ height: `${height}%` }}
              />
              <span
                className={`absolute left-1/2 mb-1 -translate-x-1/2 bg-ground px-[3px] text-sm leading-[1.1] ${
                  now ? `font-bold ${over ? "text-over" : ""}` : "text-muted"
                }`}
                style={{ bottom: `${share(label)}%` }}
              >
                {now ? euros(label, currency) : plain(label, currency)}
              </span>
            </Link>
          );
        })}
      </div>
      <div aria-hidden="true" className="flex pt-1.5 text-sm text-muted">
        {months.map((month) => (
          <span key={month.start} className="flex-1 text-center">
            {monthName(month).slice(0, 3)}
          </span>
        ))}
      </div>
    </section>
  );
}
