"use client";

import type {
  SobraBudgetStatus,
  SobraCategory,
  SobraPayment,
  SobraPaymentPatch,
} from "@repo/schemas/sobra";
import { useMutation } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";

import { write } from "@/lib/client/api";
import { longDate } from "@/lib/client/dates";
import { euros, isOver, paid } from "@/lib/client/money";
import { useCategories, useOverview } from "@/lib/client/queries";
import { buttonClass } from "./button-class";
import { addCategory, categoryOption } from "./category-field";
import { PaymentDialog } from "./payment-dialog";
import { useChoices } from "./picker";
import { Button, Empty, Failure, Field, focusNow, Switch, Waiting } from "./ui";

interface Placed {
  payment: SobraPayment;
  into: string;
}

export function Check({ first }: { first: string | null }) {
  const overview = useOverview();
  const categories = useCategories().data ?? [];
  const [gone, setGone] = useState<readonly string[]>([]);
  const [later, setLater] = useState<readonly string[]>([]);
  const [last, setLast] = useState<Placed | null>(null);
  const [changing, setChanging] = useState(false);

  const place = useMutation({
    mutationFn: async ({
      payment,
      patch,
      name,
    }: {
      payment: SobraPayment;
      patch: SobraPaymentPatch;
      into: string;
      /** A category to make first. */
      name?: string;
    }) => {
      const categoryId = name ? await addCategory(name) : patch.categoryId;
      await write(`payments/${payment.id}`, "PATCH", {
        ...patch,
        ...(categoryId === undefined ? {} : { categoryId }),
      });
    },
    onSuccess: (_, { payment, into }) => {
      setGone((held) => [...held, payment.id]);
      setLast({ payment, into });
    },
  });

  const { data } = overview;
  if (!data) {
    return (
      <Waiting error={overview.error} retry={() => void overview.refetch()} />
    );
  }
  const waiting = data.toCheck.filter((payment) => !gone.includes(payment.id));
  const next = waiting.filter((payment) => !later.includes(payment.id));
  const payment = next.find(({ id }) => id === first) ?? next[0];
  // The list is only read again once the server has caught up.
  const placedHere = data.toCheck.length - waiting.length;
  const count = Math.max(0, data.toCheckCount - placedHere);

  return (
    <div className="max-w-6xl">
      <div className="flex min-h-11 items-center justify-between gap-4 md:mb-3">
        <h1 className="font-bold">
          {count === 0 ? "To check" : `${count} to check`}
        </h1>
        {payment && next.length > 1 ? (
          <button
            type="button"
            className="min-h-11 text-muted hover:text-ink"
            onClick={() => setLater([...later, payment.id])}
          >
            Later
          </button>
        ) : null}
      </div>
      <div aria-live="polite" className="text-[15px] text-muted empty:hidden">
        {last ? (
          <>
            {last.payment.shop}, {last.into}{" "}
            <button
              type="button"
              className="ml-2 font-medium text-ink underline decoration-before underline-offset-[3px]"
              onClick={() => setChanging(true)}
            >
              Change
            </button>
          </>
        ) : null}
      </div>
      {payment ? (
        <Placing
          key={payment.id}
          payment={payment}
          currency={data.currency}
          categories={categories}
          budgets={data.budgets}
          pending={place.isPending}
          error={place.error}
          onPlace={(patch, into, name) =>
            place.mutate({ payment, patch, into, name })
          }
        />
      ) : waiting.length > 0 ? (
        <Empty
          action={<Button onClick={() => setLater([])}>Go through them</Button>}
        >
          {waiting.length} left for later
        </Empty>
      ) : count > 0 ? (
        <p role="status" className="py-4 text-muted">
          Getting the next one
        </p>
      ) : (
        <Empty
          action={
            <Link href="/" className={buttonClass()}>
              Overview
            </Link>
          }
        >
          All checked
        </Empty>
      )}
      {changing && last ? (
        <PaymentDialog
          id={last.payment.id}
          currency={data.currency}
          onClose={() => setChanging(false)}
        />
      ) : null}
    </div>
  );
}

function Placing({
  payment,
  currency,
  categories,
  budgets,
  pending,
  error,
  onPlace,
}: {
  payment: SobraPayment;
  currency: string;
  categories: readonly SobraCategory[];
  budgets: readonly SobraBudgetStatus[];
  pending: boolean;
  error: Error | null;
  onPlace: (patch: SobraPaymentPatch, into: string, name?: string) => void;
}) {
  const [always, setAlways] = useState(true);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const guess = payment.category?.id;
  const left = new Map(budgets.map((budget) => [budget.id, budget.leftMinor]));
  const choices = categories
    .filter(
      (category) => category.kind === "spending" || payment.amountMinor > 0,
    )
    .toSorted(
      (one, other) =>
        Number(other.id === guess) - Number(one.id === guess) ||
        other.payments - one.payments ||
        one.name.localeCompare(other.name),
    )
    .map((category) => ({
      ...category,
      value: category.id,
      label: category.name,
      tags: categoryOption(category).tags,
    }));
  const { controls, shown } = useChoices(choices);

  return (
    <div className="grid items-start gap-x-14 lg:grid-cols-[1fr_1.3fr]">
      <div>
        <h2 className="mt-3 text-[clamp(26px,8vw,36px)] leading-tight font-semibold tracking-[-0.025em]">
          {payment.shop}
        </h2>
        <p className="mt-1 text-[clamp(52px,17vw,72px)] leading-none font-semibold tracking-[-0.04em]">
          {paid(payment, currency)}
        </p>
        <p className="mt-3 font-medium">
          {longDate(payment.date)}, {payment.account.name}
        </p>
        <p className="mt-0.5 text-sm break-words text-muted">
          {payment.detail}
        </p>
        <div className="mt-5 border-t border-line py-1">
          <Switch
            label={`Always for ${payment.shop}`}
            checked={always}
            onChange={setAlways}
          />
        </div>
        <Failure error={error} />
      </div>
      <div className="mt-4 lg:mt-3">
        {controls}
        <ul>
          {shown.map((category) => {
            const budget = category.budgetId
              ? left.get(category.budgetId)
              : undefined;
            const guessed = category.id === guess;
            return (
              <li key={category.id} className="border-t border-line">
                <button
                  type="button"
                  disabled={pending}
                  onClick={() =>
                    onPlace({ categoryId: category.id, always }, category.name)
                  }
                  className={`flex min-h-[54px] w-full items-center justify-between gap-4 text-left text-[17px] font-semibold disabled:opacity-60 ${
                    guessed
                      ? "bg-ink px-4 text-ground"
                      : "hover:bg-surface md:hover:px-4 md:transition-[padding]"
                  }`}
                >
                  {category.name}
                  {budget === undefined ? null : (
                    <span
                      className={`text-[15px] font-medium ${guessed ? "" : isOver(budget) ? "text-over" : "text-muted"}`}
                    >
                      {euros(Math.abs(budget), currency)}{" "}
                      {isOver(budget) ? "over" : "left"}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
          <li className="border-t border-line">
            {adding ? (
              <form
                className="flex items-end gap-2 py-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  const made = name.trim();
                  if (made) onPlace({ always }, made, made);
                }}
              >
                <Field label="New category" className="flex-1">
                  <input
                    ref={focusNow}
                    className="control"
                    maxLength={60}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                  />
                </Field>
                <Button type="submit" disabled={pending || !name.trim()}>
                  Add
                </Button>
              </form>
            ) : (
              <button
                type="button"
                className="min-h-[54px] w-full text-left text-[17px] font-medium text-muted hover:text-ink"
                onClick={() => setAdding(true)}
              >
                New category
              </button>
            )}
          </li>
          <li className="border-y border-line">
            <button
              type="button"
              disabled={pending}
              className="min-h-[54px] w-full text-left text-[17px] font-medium text-muted hover:text-ink disabled:opacity-60"
              onClick={() => onPlace({ excluded: true }, "not spending")}
            >
              Not spending
            </button>
          </li>
        </ul>
      </div>
    </div>
  );
}
