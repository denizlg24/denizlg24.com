"use client";

import { useState } from "react";

import { longDate } from "@/lib/client/dates";
import { against, euros, isOver } from "@/lib/client/money";
import { useBudgets, useMe } from "@/lib/client/queries";
import { BudgetForm } from "./budget-form";
import { BudgetTabs } from "./budget-tabs";
import { BudgetsTable } from "./budgets-table";
import { Suggestions } from "./suggestions";
import { AddButton, Empty, Waiting } from "./ui";

export function Budgets() {
  const currency = useMe().data?.currency ?? "EUR";
  const { data, error, refetch } = useBudgets();
  const [adding, setAdding] = useState(false);
  const has = (data?.budgets.length ?? 0) > 0;

  return (
    <>
      <h1 className="sr-only">Budgets</h1>
      <BudgetTabs>
        <AddButton what="budget" onClick={() => setAdding(true)} />
      </BudgetTabs>
      {data ? (
        <div className="flex flex-col gap-10">
          {has ? (
            <>
              <Headline data={data} currency={currency} />
              <BudgetsTable
                budgets={data.budgets}
                otherSpentMinor={data.otherSpentMinor}
                total={data.total}
                period={data.period}
                currency={currency}
                detailed
              />
            </>
          ) : null}
          <Suggestions
            currency={currency}
            title={has ? "More to budget" : "Suggested budgets"}
            preselected={!has}
            fallback={has ? null : <Empty>No budgets yet</Empty>}
          />
        </div>
      ) : (
        <Waiting error={error} retry={() => void refetch()} />
      )}
      {adding ? (
        <BudgetForm currency={currency} onClose={() => setAdding(false)} />
      ) : null}
    </>
  );
}

function Headline({
  data,
  currency,
}: {
  data: NonNullable<ReturnType<typeof useBudgets>["data"]>;
  currency: string;
}) {
  const { leftMinor, availableMinor, forecastMinor } = data.total;
  const forecast = against(forecastMinor, availableMinor, currency);
  const over = isOver(leftMinor);
  return (
    <div>
      <p
        className={`text-[clamp(52px,17vw,64px)] leading-none font-semibold tracking-[-0.035em] ${over ? "text-over" : ""}`}
      >
        {euros(Math.abs(leftMinor), currency)}
      </p>
      <p className="mt-2 text-[17px] font-medium">
        {over ? "over" : "left of"}{" "}
        {over ? "" : euros(availableMinor, currency)} until{" "}
        {longDate(data.period.end)},{" "}
        <span className={forecast.over ? "text-over" : ""}>
          forecast {forecast.text}
        </span>
      </p>
    </div>
  );
}
