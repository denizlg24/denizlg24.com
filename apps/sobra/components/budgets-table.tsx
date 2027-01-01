"use client";

import type { SobraBudgetStatus, SobraPeriod } from "@repo/schemas/sobra";
import Link from "next/link";
import type { ReactNode } from "react";

import { monthName } from "@/lib/client/dates";
import { against, euros, forecastLine, isOver } from "@/lib/client/money";
import { Figures } from "./figures";
import { Meter, MonthBars } from "./meter";

interface Sums {
  availableMinor: number;
  spentMinor: number;
  afterBillsMinor: number;
  forecastMinor: number;
}

const cell = "border-b border-line px-3 py-[11px]";
const number = `${cell} text-right`;

export const monthLabels = (budget: SobraBudgetStatus) =>
  budget.months.map((month) => ({
    label: monthName(month).slice(0, 3),
    spentMinor: month.spentMinor,
  }));

export function BudgetsTable({
  budgets,
  otherSpentMinor,
  total,
  period,
  currency,
  detailed = false,
}: {
  budgets: readonly SobraBudgetStatus[];
  otherSpentMinor: number;
  total: Sums;
  period: SobraPeriod;
  currency: string;
  /** Adds what each budget covers and what it carried over. */
  detailed?: boolean;
}) {
  const today = period.day / period.days;
  const show = (minor: number) => euros(minor, currency);
  const extra = (budget: SobraBudgetStatus): string | null => {
    if (!detailed) return null;
    const names = budget.categories.map((category) => category.name).join(", ");
    return [
      budget.billsMinor ? `${show(budget.billsMinor)} due` : null,
      names === budget.name ? null : names,
      budget.carryMinor === 0
        ? null
        : `${show(budget.carryMinor)} carried over`,
    ]
      .filter((part) => part !== null)
      .join(", ");
  };
  const all = against(total.forecastMinor, total.availableMinor, currency);

  return (
    <>
      <table className="hidden w-full border-separate border-spacing-0 md:table">
        <thead className="text-sm text-muted">
          <tr>
            <Head className="w-[18%] pl-0 text-left">Budget</Head>
            <Head className="w-[24%] text-left">Used</Head>
            <Head className="w-[10%]">Spent</Head>
            <Head className="w-[10%]">Limit</Head>
            <Head className="w-[11%]">After bills</Head>
            <Head className="w-[13%] max-lg:pr-0">Projected gap</Head>
            <Head className="w-[14%] pr-0 max-lg:hidden">Six months</Head>
          </tr>
        </thead>
        <tbody>
          {budgets.map((budget) => {
            const forecast = against(
              budget.forecastMinor,
              budget.availableMinor,
              currency,
            );
            const note = extra(budget);
            return (
              <tr key={budget.id} className="group relative">
                <th scope="row" className={`${cell} pl-0 text-left`}>
                  <Link
                    href={`/budgets/${budget.id}`}
                    className="font-semibold decoration-before underline-offset-[3px] group-hover:underline after:absolute after:inset-0"
                  >
                    {budget.name}
                  </Link>
                  {note ? (
                    <span className="block text-sm text-muted">{note}</span>
                  ) : null}
                </th>
                <td className={cell}>
                  <Meter
                    spentMinor={budget.spentMinor}
                    availableMinor={budget.availableMinor}
                    today={today}
                  />
                </td>
                <td className={number}>
                  <Figures>{show(budget.spentMinor)}</Figures>
                </td>
                <td className={`${number} text-muted`}>
                  <Figures>{show(budget.availableMinor)}</Figures>
                </td>
                <td
                  className={`${number} font-bold ${isOver(budget.afterBillsMinor) ? "text-over" : ""}`}
                >
                  <Figures>{show(budget.afterBillsMinor)}</Figures>
                </td>
                <td
                  className={`${number} font-medium max-lg:pr-0 ${forecast.over ? "text-over" : ""}`}
                >
                  {forecast.text}
                </td>
                <td className={`${number} pr-0 max-lg:hidden`}>
                  <MonthBars months={monthLabels(budget)} currency={currency} />
                </td>
              </tr>
            );
          })}
          {otherSpentMinor === 0 ? null : (
            <tr className="group relative">
              <th scope="row" className={`${cell} pl-0 text-left`}>
                <Link
                  href="/spending?budget=none"
                  className="font-medium text-muted decoration-before underline-offset-[3px] group-hover:underline after:absolute after:inset-0"
                >
                  No budget
                </Link>
              </th>
              <td className={cell} />
              <td className={number}>
                <Figures>{show(otherSpentMinor)}</Figures>
              </td>
              <td className={number} />
              <td className={number} />
              <td className={number} />
              <td className={`${cell} max-lg:hidden`} />
            </tr>
          )}
        </tbody>
        <tfoot className="font-bold">
          <tr>
            <th scope="row" className="py-3.5 pr-3 text-left">
              Total
            </th>
            <td className="px-3">
              <Meter {...total} today={today} />
            </td>
            <td className="px-3 text-right">
              <Figures>{show(total.spentMinor)}</Figures>
            </td>
            <td className="px-3 text-right">
              <Figures>{show(total.availableMinor)}</Figures>
            </td>
            <td
              className={`px-3 text-right ${isOver(total.afterBillsMinor) ? "text-over" : ""}`}
            >
              <Figures>{show(total.afterBillsMinor)}</Figures>
            </td>
            <td
              className={`px-3 text-right max-lg:pr-0 ${all.over ? "text-over" : ""}`}
            >
              {all.text}
            </td>
            <td className="max-lg:hidden" />
          </tr>
        </tfoot>
      </table>

      <ul className="md:hidden">
        {budgets.map((budget) => {
          const over = isOver(budget.afterBillsMinor);
          const forecast = against(
            budget.forecastMinor,
            budget.availableMinor,
            currency,
          );
          const note = extra(budget);
          return (
            <li key={budget.id} className="border-t border-line">
              <Link
                href={`/budgets/${budget.id}`}
                className="block pt-[11px] pb-3"
              >
                <span className="mb-[9px] flex justify-between gap-3">
                  <span className="font-semibold">{budget.name}</span>
                  <b className={`shrink-0 ${over ? "text-over" : ""}`}>
                    {show(Math.abs(budget.afterBillsMinor))}{" "}
                    {over ? "over" : "left"}
                  </b>
                </span>
                <Meter
                  spentMinor={budget.spentMinor}
                  availableMinor={budget.availableMinor}
                  today={today}
                />
                <span className="mt-2 flex justify-between gap-3 text-sm text-muted">
                  <span>
                    {show(budget.spentMinor)} of{" "}
                    <Figures>{show(budget.availableMinor)}</Figures>
                  </span>
                  <span className={forecast.over ? "text-over" : ""}>
                    {forecastLine(forecast.text)}
                  </span>
                </span>
                {note ? (
                  <span className="mt-0.5 block text-sm text-muted">
                    {note}
                  </span>
                ) : null}
              </Link>
            </li>
          );
        })}
        {otherSpentMinor === 0 ? null : (
          <li className="border-t border-line">
            <Link
              href="/spending?budget=none"
              className="flex justify-between gap-3 py-3 text-muted"
            >
              <span className="font-medium">No budget</span>
              <span>{show(otherSpentMinor)} spent</span>
            </Link>
          </li>
        )}
        <li className="border-t border-line pt-[11px]">
          <span className="mb-[9px] flex justify-between gap-3 font-bold">
            <span>Total after bills</span>
            <span className={isOver(total.afterBillsMinor) ? "text-over" : ""}>
              {show(Math.abs(total.afterBillsMinor))}{" "}
              {isOver(total.afterBillsMinor) ? "over" : "left"}
            </span>
          </span>
          <Meter {...total} today={today} />
          <span className="mt-2 flex justify-between gap-3 text-sm text-muted">
            <span>
              {show(total.spentMinor)} of{" "}
              <Figures>{show(total.availableMinor)}</Figures>
            </span>
            <span className={all.over ? "text-over" : ""}>
              {forecastLine(all.text)}
            </span>
          </span>
        </li>
      </ul>
    </>
  );
}

export function Head({
  className = "",
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <th
      scope="col"
      className={`border-b border-line px-3 py-2.5 font-medium ${className.includes("text-left") ? "" : "text-right"} ${className}`}
    >
      {children}
    </th>
  );
}
