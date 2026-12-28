"use client";

import type { SobraBudgetInput } from "@repo/schemas/sobra";
import { useMutation } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";

import { write } from "@/lib/client/api";
import { euros, parseMoney, typed } from "@/lib/client/money";
import { useSuggestions } from "@/lib/client/queries";
import { Button, Failure, SectionHead } from "./ui";

/** Budgets worth having, from what the last months cost: adjust and add. */
export function Suggestions({
  currency,
  title,
  preselected,
  fallback = null,
}: {
  currency: string;
  title: string;
  /** Shown when there is nothing to suggest. */
  fallback?: ReactNode;
  /** Ticked from the start, for someone who has no budgets yet. */
  preselected: boolean;
}) {
  const { data } = useSuggestions();
  const [changed, setChanged] = useState<Record<string, boolean>>({});
  const [limits, setLimits] = useState<Record<string, string>>({});
  const add = useMutation({
    mutationFn: (budgets: SobraBudgetInput[]) =>
      write("budgets", "POST", budgets),
    onSuccess: () => setChanged({}),
  });
  if (!data) return null;
  if (data.length === 0) return fallback;

  const rows = data.map((suggestion) => {
    const id = suggestion.categoryIds.join();
    const text = limits[id] ?? typed(suggestion.limitMinor, currency);
    const limitMinor = parseMoney(text, currency);
    return {
      ...suggestion,
      id,
      text,
      limitMinor,
      ticked: changed[id] ?? preselected,
    };
  });
  const chosen = rows.filter((row) => row.ticked);
  const budgets = chosen.flatMap((row): SobraBudgetInput[] =>
    row.limitMinor
      ? [
          {
            name: row.name,
            limitMinor: row.limitMinor,
            rollover: "none",
            categoryIds: row.categoryIds,
          },
        ]
      : [],
  );
  const total = budgets.reduce((sum, budget) => sum + budget.limitMinor, 0);

  return (
    <section className="max-w-3xl">
      <SectionHead title={title}>
        {chosen.length > 0 ? (
          <span className="text-sm text-muted">
            {euros(total, currency)} a month
          </span>
        ) : null}
      </SectionHead>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (budgets.length === chosen.length) add.mutate(budgets);
        }}
      >
        <ul>
          {rows.map((row) => (
            <li
              key={row.id}
              className="flex items-center gap-4 border-t border-line py-2"
            >
              <label className="flex min-h-11 flex-1 items-center gap-3">
                <input
                  type="checkbox"
                  checked={row.ticked}
                  onChange={(event) =>
                    setChanged({ ...changed, [row.id]: event.target.checked })
                  }
                />
                <span className="flex flex-1 flex-wrap justify-between gap-x-4">
                  <span className="font-semibold">{row.name}</span>
                  <span className="text-sm text-muted sm:text-base">
                    {euros(row.averageMinor, currency)} on average
                  </span>
                </span>
              </label>
              <input
                aria-label={`${row.name} limit`}
                aria-invalid={row.ticked && !row.limitMinor}
                inputMode="decimal"
                value={row.text}
                onChange={(event) => {
                  setLimits({ ...limits, [row.id]: event.target.value });
                  setChanged({ ...changed, [row.id]: true });
                }}
                className="control w-24! text-right tabular-nums aria-invalid:border-over"
              />
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-4 border-t border-line pt-4">
          <Button
            type="submit"
            kind="primary"
            disabled={
              add.isPending ||
              chosen.length === 0 ||
              budgets.length !== chosen.length
            }
          >
            Add {chosen.length === 0 ? "" : `${chosen.length} `}
            {chosen.length === 1 ? "budget" : "budgets"}
          </Button>
          <Failure error={add.error} />
        </div>
      </form>
    </section>
  );
}
