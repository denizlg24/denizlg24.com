"use client";

import type { SobraOverview } from "@repo/schemas/sobra";
import Link from "next/link";
import { type ReactNode, useState } from "react";

import { longDate, monthBefore, shortDate } from "@/lib/client/dates";
import { against, euros, isOver, paid } from "@/lib/client/money";
import { useOverview } from "@/lib/client/queries";
import { BudgetForm } from "./budget-form";
import { BudgetsTable } from "./budgets-table";
import { buttonClass } from "./button-class";
import { Figures } from "./figures";
import { SpendingLine } from "./spending-line";
import { Suggestions } from "./suggestions";
import { Button, Empty, SectionHead, Waiting } from "./ui";

function Plan({ data }: { data: SobraOverview }) {
  const { plan, currency } = data;
  const rows: [string, number | null][] = [
    ["Budget with carryover", data.availableMinor],
    ["Spent so far", data.spentMinor],
    ["Bills still due", data.billsMinor],
    ["Budget after bills", plan.afterBillsMinor],
    ["More everyday spending", plan.everydayMinor],
    ["Projected spending", data.forecastMinor],
    ["Income received", data.incomeMinor],
    ["Income still due", plan.expectedIncomeMinor],
    ["Projected income less spending", plan.projectedNetMinor],
  ];
  return (
    <details>
      <summary className="cursor-pointer font-semibold">
        Month-end forecast · {longDate(data.period.end)}
      </summary>
      <dl className="mt-3 max-w-xl">
        {rows.map(([label, value]) =>
          value === null ? null : (
            <div
              key={label}
              className="flex justify-between gap-3 border-t border-line py-2"
            >
              <dt>{label}</dt>
              <dd className="shrink-0 whitespace-nowrap font-medium tabular-nums">
                {euros(value, currency, { cents: true })}
              </dd>
            </div>
          ),
        )}
      </dl>
    </details>
  );
}

export function Overview({ canConnect }: { canConnect: boolean }) {
  const { data, error, refetch } = useOverview();
  if (!data) return <Waiting error={error} retry={() => void refetch()} />;

  if (data.accounts.count === 0) {
    return (
      <>
        <h1 className="sr-only">Overview</h1>
        <Empty
          action={
            canConnect ? (
              <Link href="/connect" className={buttonClass("primary")}>
                Connect a bank
              </Link>
            ) : (
              <Link href="/spending?add=1" className={buttonClass("primary")}>
                Add a payment
              </Link>
            )
          }
        >
          Nothing here yet
        </Empty>
      </>
    );
  }
  const reading =
    data.accounts.syncing &&
    data.spentMinor === 0 &&
    data.lastSpentMinor === null;
  if (reading) {
    return (
      <>
        <h1 className="sr-only">Overview</h1>
        <p role="status" className="py-3 text-[17px] font-medium">
          Getting your payments
        </p>
      </>
    );
  }

  return (
    <div className="flex flex-col gap-7 md:gap-[38px]">
      <h1 className="sr-only">Overview</h1>
      <KeyFigures overview={data} />
      <Plan data={data} />
      <div className="flex flex-col gap-x-14 gap-y-7 lg:flex-row">
        <div className="lg:flex-[2.4]">
          <SpendingLine overview={data} />
        </div>
        <div className="flex flex-col gap-[26px] lg:max-w-[440px] lg:flex-1 lg:basis-[280px]">
          <ToCheck overview={data} />
          <ComingUp overview={data} />
        </div>
      </div>
      <Budgets overview={data} />
      {data.unconverted > 0 ? (
        <p className="text-sm text-muted">
          {data.unconverted} payment{data.unconverted === 1 ? "" : "s"} left
          out, no exchange rate yet
        </p>
      ) : null}
    </div>
  );
}

function Figure({
  label,
  value,
  note,
  over = false,
}: {
  label: string;
  value: string;
  note?: ReactNode;
  over?: boolean;
}) {
  return (
    <div className="flex-1">
      <span className="block text-sm text-muted md:text-[15px]">{label}</span>
      <span className="my-0.5 block text-[clamp(20px,6.4vw,25px)] leading-tight font-semibold tracking-[-0.03em] md:mt-1.5 md:mb-2 md:text-[clamp(30px,3.4vw,44px)] md:leading-none">
        {value}
      </span>
      <span
        className={`block text-[13px] font-medium md:min-h-5 md:text-[15px] ${over ? "text-over" : ""}`}
      >
        {note}
      </span>
    </div>
  );
}

function KeyFigures({ overview }: { overview: SobraOverview }) {
  const { currency, period, leftMinor, perDayMinor, availableMinor } = overview;
  const show = (minor: number) => euros(minor, currency);
  const gap =
    overview.lastSpentMinor === null
      ? null
      : overview.spentMinor - overview.lastSpentMinor;
  const compared =
    gap === null ? null : `${show(Math.abs(gap))} ${gap < 0 ? "less" : "more"}`;
  const than = compared ? (
    <>
      {compared}
      <span className="max-md:hidden"> than {monthBefore(period)}</span>
    </>
  ) : null;
  const forecast =
    availableMinor === null
      ? null
      : against(overview.forecastMinor, availableMinor, currency);
  const due = overview.plan.billCount;
  const bills = due === 0 ? "None this month" : `${due} to come`;
  const until = longDate(period.end);
  const budgeted = leftMinor !== null;
  const hero = overview.plan.afterBillsMinor ?? overview.spentMinor;
  const over = budgeted && isOver(hero);

  return (
    <section
      aria-label="Key figures"
      className="flex flex-col gap-5 md:flex-row md:items-end md:gap-[clamp(20px,3vw,40px)]"
    >
      <div className="md:flex-[1.5]">
        <span className="hidden text-[15px] text-muted md:block">
          {budgeted ? "Budget after bills" : "Spent"}
        </span>
        <span
          className={`-ml-0.5 block text-[clamp(56px,19.5vw,76px)] leading-[0.95] font-semibold tracking-[-0.04em] md:mt-1.5 md:mb-2 md:text-[clamp(60px,6.9vw,88px)] md:leading-none ${over ? "text-over" : ""}`}
        >
          {over ? <span className="max-md:hidden">−</span> : null}
          {show(over ? Math.abs(hero) : hero)}
        </span>
        <p className="mt-2 text-[17px] font-medium md:mt-0 md:min-h-5 md:text-[15px]">
          {budgeted ? (
            <>
              <span className="md:hidden">
                {over ? "short after bills, " : "after bills, "}
              </span>
              {over || perDayMinor === null
                ? `until ${until}`
                : `${euros(perDayMinor, currency, { cents: true })} a day until ${until}`}
            </>
          ) : (
            <>
              <span className="md:hidden">spent, </span>
              {compared
                ? `${compared} than ${monthBefore(period)}`
                : `since ${longDate(period.start)}`}
            </>
          )}
        </p>
      </div>
      <div className="flex gap-3.5 md:flex-[3] md:gap-[clamp(20px,3vw,40px)]">
        {budgeted ? (
          <Figure label="Spent" value={show(overview.spentMinor)} note={than} />
        ) : (
          <Figure
            label="Money in"
            value={show(overview.incomeMinor)}
            note={
              <span className="max-md:hidden">
                since {shortDate(period.start)}
              </span>
            }
          />
        )}
        <Figure
          label="Projected"
          value={show(overview.forecastMinor)}
          note={
            forecast ? (
              <>
                {forecast.text}
                {forecast.text === "On budget" ? null : (
                  <span className="max-md:hidden"> budget</span>
                )}
              </>
            ) : (
              <span className="max-md:hidden">by {until}</span>
            )
          }
          over={forecast?.over}
        />
        <Figure
          label="Bills due"
          value={show(overview.billsMinor)}
          note={bills}
        />
      </div>
    </section>
  );
}

function ToCheck({ overview }: { overview: SobraOverview }) {
  if (overview.toCheckCount === 0) return null;
  return (
    <section>
      <SectionHead title="To check">
        {overview.toCheckCount > 1 ? (
          <Link
            href="/check"
            className="text-sm font-medium underline decoration-before underline-offset-[3px] hover:decoration-ink"
          >
            Check all {overview.toCheckCount}
          </Link>
        ) : null}
      </SectionHead>
      <ul className="grid gap-1.5">
        {overview.toCheck.map((payment) => (
          <li key={payment.id}>
            <Link
              href={`/check?first=${payment.id}`}
              className="flex min-h-[64px] items-center justify-between gap-3 rounded-[6px] bg-track px-3.5 py-2 hover:opacity-90"
            >
              <span className="font-semibold">
                {payment.shop}
                <span className="block text-sm font-normal">
                  {payment.category
                    ? `${payment.category.name}?`
                    : shortDate(payment.date)}
                </span>
              </span>
              <b className="shrink-0">
                <Figures>{paid(payment, overview.currency)}</Figures>
              </b>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ComingUp({ overview }: { overview: SobraOverview }) {
  const { upcoming, currency, billsMinor } = overview;
  return (
    <section>
      <SectionHead title="Coming up">
        <span className="text-sm text-muted">
          {euros(billsMinor, currency)} this month
        </span>
      </SectionHead>
      {upcoming.length === 0 ? (
        <p className="border-t border-line py-[11px]">
          <Link
            href="/budgets/bills"
            className="font-medium underline decoration-before underline-offset-[3px]"
          >
            Add a bill
          </Link>
        </p>
      ) : (
        <ul>
          {upcoming.map((bill) => (
            <li
              key={`${bill.recurringId}${bill.date}`}
              className="flex gap-3.5 border-t border-line py-[11px]"
            >
              <span
                className={`w-[50px] shrink-0 ${bill.late ? "font-medium text-over" : "text-muted"}`}
              >
                {bill.late ? "Late" : shortDate(bill.date)}
              </span>
              <Link
                href={`/budgets/bills?q=${encodeURIComponent(bill.name)}`}
                className="flex-1 truncate font-medium decoration-before underline-offset-[3px] hover:underline"
              >
                {bill.name}
              </Link>
              <span className="font-semibold">
                <Figures>{euros(bill.amountMinor, currency)}</Figures>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Budgets({ overview }: { overview: SobraOverview }) {
  const [adding, setAdding] = useState(false);
  const { currency, availableMinor, leftMinor } = overview;
  if (availableMinor === null || leftMinor === null) {
    return (
      <div className="flex flex-col items-start gap-3 [&>section]:w-full">
        <Suggestions
          currency={currency}
          title="Budgets"
          preselected
          fallback={
            <section>
              <SectionHead title="Budgets" />
              <p className="font-medium">No budgets yet</p>
            </section>
          }
        />
        <Button onClick={() => setAdding(true)}>Make your own</Button>
        {adding ? (
          <BudgetForm currency={currency} onClose={() => setAdding(false)} />
        ) : null}
      </div>
    );
  }
  return (
    <section>
      <SectionHead title="Budgets">
        <span className="text-sm text-muted">Mark shows today</span>
      </SectionHead>
      <BudgetsTable
        budgets={overview.budgets}
        otherSpentMinor={overview.otherSpentMinor}
        total={{
          availableMinor,
          afterBillsMinor: overview.plan.afterBillsMinor ?? leftMinor,
          spentMinor: overview.spentMinor,
          forecastMinor: overview.forecastMinor,
        }}
        period={overview.period}
        currency={currency}
      />
    </section>
  );
}
