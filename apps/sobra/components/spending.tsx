"use client";

import type {
  SobraAccount,
  SobraCategory,
  SobraPayment,
} from "@repo/schemas/sobra";
import { useEffect, useRef, useState } from "react";

import { shortAndYear } from "@/lib/client/dates";
import { euros, paid, parseMoney, typed } from "@/lib/client/money";
import {
  PAGE,
  useAccounts,
  useBudgets,
  useCategories,
  useMe,
  usePayments,
} from "@/lib/client/queries";
import {
  EMPTY_VIEW,
  FLOWS,
  filterCount,
  isFiltered,
  PERIODS,
  pickedDays,
  type SpendingView,
  spendingRequest,
  toBars,
} from "@/lib/client/spending";
import { useView } from "@/lib/client/use-view";
import { AddPayment } from "./add-payment";
import { DayBars } from "./day-bars";
import { Figures } from "./figures";
import { AmountField, DateField, FilterDialog } from "./filter-dialog";
import { PaymentDialog } from "./payment-dialog";
import { AddButton, Button, Chip, Empty, Field, Waiting } from "./ui";

const TITLES: Record<SpendingView["flow"], string> = {
  spending: "Spending",
  in: "Money in",
  all: "Out, less money in",
};

export function Spending({ today }: { today: string }) {
  const { view, setView, paymentId, openPayment, adding } = useView();
  const currency = useMe().data?.currency ?? "EUR";
  const accounts = (useAccounts().data?.accounts ?? []).filter(
    (account) => !account.hidden,
  );
  const budgets = useBudgets().data?.budgets ?? [];
  const categories = useCategories().data ?? [];
  const query = usePayments(spendingRequest(view, today));
  const [cleared, setCleared] = useState(0);
  const [open, setOpen] = useState<"add" | "filters" | null>(
    adding ? "add" : null,
  );

  const first = query.data?.pages[0];
  const payments = query.data?.pages.flatMap((page) => page.payments) ?? [];
  const patch = (change: Partial<SpendingView>, how?: "push" | "replace") =>
    setView({ ...view, on: undefined, ...change }, how);
  const money = (minor: number) => euros(minor, currency, { cents: true });
  const count = first?.count ?? 0;
  const left = count - payments.length;
  const picked = pickedDays(view);
  const clear = () => {
    setView(EMPTY_VIEW);
    setCleared(cleared + 1);
  };
  const sort = (key: SpendingView["sort"]) =>
    setView({
      ...view,
      sort: key,
      dir:
        view.sort === key
          ? view.dir === "asc"
            ? "desc"
            : "asc"
          : key === "shop"
            ? "asc"
            : "desc",
    });
  const chips =
    budgets.length > 0
      ? budgets.map(({ id, name }) => ({ id, name, key: "budget" as const }))
      : categories
          .filter((category) => category.kind === "spending")
          .toSorted((one, other) => other.payments - one.payments)
          .slice(0, 8)
          .map(({ id, name }) => ({ id, name, key: "category" as const }));
  const filters = filterCount(view);

  return (
    <div className="flex flex-col gap-4 md:gap-[26px]">
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
        <div>
          <h1 className="text-[15px] text-muted max-md:sr-only">
            {TITLES[view.flow]}
          </h1>
          <p
            aria-live="polite"
            className="text-[clamp(44px,13.4vw,52px)] leading-none font-semibold tracking-[-0.035em] md:mt-1.5 md:text-[64px]"
          >
            {first ? money(first.totalMinor) : " "}
          </p>
          {picked ? (
            <p className="mt-2 text-[15px] font-medium">
              {shortAndYear(picked.from, today)}
              {picked.to === picked.from
                ? ""
                : ` to ${shortAndYear(picked.to, today)}`}{" "}
              <button
                type="button"
                className="ml-2 underline decoration-before underline-offset-[3px]"
                onClick={() => patch({})}
              >
                All days
              </button>
            </p>
          ) : null}
        </div>
        <div className="flex items-end gap-6 max-md:w-full max-md:items-center max-md:justify-between">
          {first ? (
            <p className="max-md:text-[15px]">
              <span className="font-medium">
                {count} payment{count === 1 ? "" : "s"}
              </span>
              <span className="text-muted max-md:hidden">
                <br />
                {money(first.averageMinor)} on average
              </span>
              <span className="text-muted md:hidden">
                , {money(first.averageMinor)} on average
              </span>
            </p>
          ) : null}
          <AddButton what="payment" onClick={() => setOpen("add")} />
        </div>
      </div>

      <div role="search" className="grid gap-3">
        <div className="flex flex-wrap items-end gap-2 md:gap-3">
          <SearchBox view={view} onSearch={(q) => patch({ q }, "replace")} />
          <Button
            onClick={() => setOpen("filters")}
            className="px-4! md:hidden"
          >
            Filters{filters > 0 ? ` ${filters}` : ""}
          </Button>
          <Filters
            key={cleared}
            view={view}
            patch={patch}
            currency={currency}
            budgets={budgets}
            categories={categories}
            accounts={accounts}
          />
          {isFiltered(view) ? (
            <Button kind="quiet" className="max-md:hidden" onClick={clear}>
              Clear
            </Button>
          ) : null}
        </div>
        <div className="scrollless -mx-[clamp(16px,5.1vw,20px)] flex gap-1.5 overflow-x-auto px-[clamp(16px,5.1vw,20px)] py-0.5 md:hidden">
          <Chip
            pressed={!view.budget && !view.category}
            onClick={() => patch({ budget: undefined, category: undefined })}
          >
            All
          </Chip>
          {chips.map(({ id, name, key }) => (
            <Chip
              key={id}
              pressed={view[key] === id}
              onClick={() =>
                patch({
                  budget: undefined,
                  category: undefined,
                  [key]: view[key] === id ? undefined : id,
                })
              }
            >
              {name}
            </Chip>
          ))}
        </div>
      </div>

      {first ? (
        <div
          className={`flex flex-col gap-4 transition-opacity md:gap-[26px] ${query.isPlaceholderData ? "opacity-60" : ""}`}
          aria-busy={query.isPlaceholderData}
        >
          {first.days.length > 1 && (count > 0 || picked) ? (
            <DayBars
              bars={toBars(first.days, view, today)}
              picked={view.on ?? null}
              onPick={(on) => setView({ ...view, on: on ?? undefined })}
              currency={currency}
              label={view.flow === "in" ? "Money in by day" : "Spending by day"}
            />
          ) : null}
          {payments.length === 0 ? (
            isFiltered(view) ? (
              <Empty action={<Button onClick={clear}>Clear</Button>}>
                No payments match
              </Empty>
            ) : (
              <Empty
                action={
                  <Button kind="primary" onClick={() => setOpen("add")}>
                    Add a payment
                  </Button>
                }
              >
                No payments this month
              </Empty>
            )
          ) : (
            <Payments
              payments={payments}
              view={view}
              today={today}
              currency={currency}
              budgeted={budgets.length > 0}
              onSort={sort}
              onOpen={openPayment}
            />
          )}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            {query.hasNextPage && left > 0 ? (
              <Button
                onClick={() => void query.fetchNextPage()}
                disabled={query.isFetchingNextPage}
              >
                Show {Math.min(PAGE, left)} more
              </Button>
            ) : null}
            {left > PAGE ? (
              <p className="text-muted">
                {payments.length} of {count}
              </p>
            ) : null}
            {first.unconverted > 0 ? (
              <p className="text-sm text-muted">
                {first.unconverted} not in the total, no exchange rate yet
              </p>
            ) : null}
          </div>
        </div>
      ) : (
        <Waiting error={query.error} retry={() => void query.refetch()} />
      )}

      {open === "add" ? (
        <AddPayment
          currency={currency}
          onClose={() => {
            setOpen(null);
            if (adding) setView(view, "replace");
          }}
        />
      ) : null}
      {open === "filters" ? (
        <FilterDialog
          view={view}
          today={today}
          currency={currency}
          budgets={budgets}
          categories={categories}
          accounts={accounts}
          onApply={(next) => {
            setView(next);
            setOpen(null);
          }}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {paymentId ? (
        <PaymentDialog
          key={paymentId}
          id={paymentId}
          held={payments.find((payment) => payment.id === paymentId)}
          currency={currency}
          onClose={() => openPayment(null)}
        />
      ) : null}
    </div>
  );
}

function SearchBox({
  view,
  onSearch,
}: {
  view: SpendingView;
  onSearch: (q: string) => void;
}) {
  const [text, setText] = useState(view.q);
  const sent = useRef(view.q);
  const search = useRef(onSearch);
  useEffect(() => {
    search.current = onSearch;
  });
  // Cleared or gone back from elsewhere: the box follows the address.
  useEffect(() => {
    if (view.q === sent.current) return;
    sent.current = view.q;
    setText(view.q);
  }, [view.q]);
  useEffect(() => {
    if (text.trim() === sent.current) return;
    const timer = window.setTimeout(() => {
      sent.current = text.trim();
      search.current(text.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [text]);
  return (
    <Field
      label="Search"
      className="flex-1 md:flex-[1_1_30%] lg:flex-[2_1_220px]"
    >
      <input
        type="search"
        className="control"
        placeholder="Shop, budget or amount"
        maxLength={80}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
    </Field>
  );
}

const AMOUNTS = [10, 25, 50, 100];

function Filters({
  view,
  patch,
  currency,
  budgets,
  categories,
  accounts,
}: {
  view: SpendingView;
  patch: (change: Partial<SpendingView>) => void;
  currency: string;
  budgets: readonly { id: string; name: string }[];
  categories: readonly SobraCategory[];
  accounts: readonly SobraAccount[];
}) {
  const steps = AMOUNTS.map(
    (amount) => parseMoney(String(amount), currency) ?? 0,
  );
  const ranged =
    view.max !== undefined ||
    (view.min !== undefined && !steps.includes(view.min));
  const [custom, setCustom] = useState(false);
  const typing = custom || ranged;
  const box = "hidden md:block md:flex-[1_1_30%] lg:flex-[1_1_130px]";
  return (
    <>
      <Field label="Period" className={box}>
        <select
          className="control"
          value={view.period}
          onChange={(event) =>
            patch({
              period: PERIODS.find(({ value }) => value === event.target.value)
                ?.value,
              from: undefined,
              to: undefined,
            })
          }
        >
          {PERIODS.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      {view.period === "custom" ? (
        <>
          <DateField
            label="From"
            className={box}
            value={view.from}
            onChange={(from) => patch({ from })}
          />
          <DateField
            label="To"
            className={box}
            value={view.to}
            onChange={(to) => patch({ to })}
          />
        </>
      ) : null}
      <Field label={budgets.length > 0 ? "Budget" : "Category"} className={box}>
        <select
          className="control"
          value={
            view.budget
              ? `budget:${view.budget}`
              : view.category
                ? `category:${view.category}`
                : ""
          }
          onChange={(event) => {
            const [kind, id] = event.target.value.split(":");
            patch({
              budget: kind === "budget" ? id : undefined,
              category: kind === "category" ? id : undefined,
            });
          }}
        >
          <option value="">
            {budgets.length > 0 ? "All budgets" : "All categories"}
          </option>
          {budgets.length > 0 ? (
            <optgroup label="Budgets">
              {budgets.map((budget) => (
                <option key={budget.id} value={`budget:${budget.id}`}>
                  {budget.name}
                </option>
              ))}
              <option value="budget:none">No budget</option>
            </optgroup>
          ) : null}
          <optgroup label="Categories">
            {categories.map((category) => (
              <option key={category.id} value={`category:${category.id}`}>
                {category.name}
              </option>
            ))}
            <option value="category:none">No category</option>
          </optgroup>
        </select>
      </Field>
      <Field label="Account" className={box}>
        <select
          className="control"
          value={view.account ?? ""}
          onChange={(event) =>
            patch({ account: event.target.value || undefined })
          }
        >
          <option value="">All accounts</option>
          {accounts.map((account) => (
            <option key={account.id} value={account.id}>
              {account.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Amount" className={box}>
        <select
          className="control"
          value={typing ? "custom" : (view.min ?? "")}
          onChange={(event) => {
            const { value } = event.target;
            setCustom(value === "custom");
            if (value !== "custom") {
              patch({
                min: value === "" ? undefined : Number(value),
                max: undefined,
              });
            }
          }}
        >
          <option value="">Any amount</option>
          {steps.map((step) => (
            <option key={step} value={step}>
              {euros(step, currency)} or more
            </option>
          ))}
          <option value="custom">Custom</option>
        </select>
      </Field>
      {typing ? (
        <AmountRange
          view={view}
          currency={currency}
          className={box}
          patch={patch}
        />
      ) : null}
      <Field label="Show" className={box}>
        <select
          className="control"
          value={view.flow}
          onChange={(event) =>
            patch({
              flow: FLOWS.find(({ value }) => value === event.target.value)
                ?.value,
            })
          }
        >
          {FLOWS.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </Field>
    </>
  );
}

function AmountRange({
  view,
  currency,
  className,
  patch,
}: {
  view: SpendingView;
  currency: string;
  className: string;
  patch: (change: Partial<SpendingView>) => void;
}) {
  const [from, setFrom] = useState(
    view.min === undefined ? "" : typed(view.min, currency),
  );
  const [to, setTo] = useState(
    view.max === undefined ? "" : typed(view.max, currency),
  );
  // Gone back to other limits: the boxes follow the address.
  useEffect(() => {
    const follow = (held: number | undefined) => (text: string) =>
      (parseMoney(text, currency) ?? undefined) === held
        ? text
        : held === undefined
          ? ""
          : typed(held, currency);
    setFrom(follow(view.min));
    setTo(follow(view.max));
  }, [view.min, view.max, currency]);
  const apply = () => {
    const min = parseMoney(from, currency) ?? undefined;
    const max = parseMoney(to, currency) ?? undefined;
    if (min !== view.min || max !== view.max) patch({ min, max });
  };
  return (
    <>
      <AmountField
        label="From"
        value={from}
        currency={currency}
        onChange={setFrom}
        onBlur={apply}
        className={className}
      />
      <AmountField
        label="To"
        value={to}
        currency={currency}
        onChange={setTo}
        onBlur={apply}
        className={className}
      />
    </>
  );
}

/** Where a payment sits, or what still has to be settled about it. */
function placeOf(payment: SobraPayment): { text: string; ask: boolean } {
  if (payment.excluded) return { text: "Not spending", ask: false };
  if (payment.transfer) return { text: "Between accounts", ask: false };
  if (payment.toCheck) {
    return {
      text: payment.category ? `${payment.category.name}?` : "To check",
      ask: true,
    };
  }
  return {
    text: payment.budget?.name ?? payment.category?.name ?? "No category",
    ask: false,
  };
}

function Payments({
  payments,
  view,
  today,
  currency,
  budgeted,
  onSort,
  onOpen,
}: {
  payments: readonly SobraPayment[];
  view: SpendingView;
  today: string;
  currency: string;
  budgeted: boolean;
  onSort: (key: SpendingView["sort"]) => void;
  onOpen: (id: string) => void;
}) {
  const amount = (payment: SobraPayment) =>
    view.flow === "in"
      ? paid(payment, currency).replace("+", "")
      : paid(payment, currency);
  const sortable = (
    key: SpendingView["sort"],
    label: string,
    className: string,
  ) => {
    const on = view.sort === key;
    return (
      <th
        scope="col"
        aria-sort={
          on ? (view.dir === "asc" ? "ascending" : "descending") : "none"
        }
        className={`border-b border-before ${className}`}
      >
        <button
          type="button"
          onClick={() => onSort(key)}
          className={`inline-flex min-h-11 items-center gap-1 font-semibold ${key === "amount" ? "flex-row-reverse" : ""}`}
        >
          {label}
          <svg
            aria-hidden="true"
            width="10"
            height="12"
            viewBox="0 0 10 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={`${on ? "" : "invisible"} ${view.dir === "asc" ? "rotate-180" : ""}`}
          >
            <path d="M5 1.500v9M1.500 7L5 10.500 8.500 7" />
          </svg>
        </button>
      </th>
    );
  };
  const cell = "border-b border-line py-3 pr-4";

  return (
    <>
      <table className="hidden w-full table-fixed border-separate border-spacing-0 md:table">
        <thead className="text-left text-sm">
          <tr>
            {sortable("date", "Date", "w-[13%]")}
            {sortable("shop", "Shop", "w-[31%]")}
            <th
              scope="col"
              className="w-[21%] border-b border-before font-semibold"
            >
              {budgeted ? "Budget" : "Category"}
            </th>
            <th
              scope="col"
              className="w-[20%] border-b border-before font-semibold"
            >
              Account
            </th>
            {sortable("amount", "Amount", "w-[15%] text-right")}
          </tr>
        </thead>
        <tbody>
          {payments.map((payment) => {
            const place = placeOf(payment);
            return (
              <tr key={payment.id} className="group relative">
                <td className={`${cell} text-muted`}>
                  {shortAndYear(payment.date, today)}
                </td>
                <th scope="row" className={`${cell} truncate text-left`}>
                  <button
                    type="button"
                    onClick={() => onOpen(payment.id)}
                    className="max-w-full truncate align-bottom font-semibold decoration-before underline-offset-[3px] group-hover:underline after:absolute after:inset-0"
                  >
                    {payment.shop}
                  </button>
                  {payment.pending ? (
                    <span className="ml-2 text-sm text-muted">Pending</span>
                  ) : null}
                </th>
                <td
                  className={`${cell} truncate ${place.ask ? "font-semibold text-over" : ""}`}
                >
                  {place.text}
                </td>
                <td className={`${cell} truncate`}>{payment.account.name}</td>
                <td
                  className={`border-b border-line py-3 text-right font-semibold ${payment.excluded || payment.transfer ? "text-muted" : ""}`}
                >
                  <Figures>{amount(payment)}</Figures>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <ul className="md:hidden">
        {payments.map((payment) => {
          const place = placeOf(payment);
          return (
            <li key={payment.id} className="border-b border-line">
              <button
                type="button"
                onClick={() => onOpen(payment.id)}
                className="flex w-full items-start justify-between gap-3 py-2.5 text-left"
              >
                <span className="font-semibold">
                  {payment.shop}
                  <span className="block text-sm font-normal text-muted">
                    {shortAndYear(payment.date, today)},{" "}
                    <span className={place.ask ? "font-medium text-over" : ""}>
                      {place.text}
                    </span>
                    {payment.pending ? ", pending" : ""}
                  </span>
                </span>
                <span
                  className={`shrink-0 font-semibold ${payment.excluded || payment.transfer ? "text-muted" : ""}`}
                >
                  <Figures>{amount(payment)}</Figures>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
