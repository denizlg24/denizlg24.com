"use client";

import type { SobraAccount, SobraCategory } from "@repo/schemas/sobra";
import { type ReactNode, useState } from "react";

import { parseMoney, typed } from "@/lib/client/money";
import { usePaymentCount } from "@/lib/client/queries";
import {
  EMPTY_VIEW,
  FLOWS,
  PERIODS,
  type SpendingView,
  spendingRequest,
} from "@/lib/client/spending";
import { categoryOption } from "./category-field";
import { Dialog } from "./dialog";
import { PickerField } from "./picker";
import { Button, Chip, Field, Group } from "./ui";

const SORTS: {
  label: string;
  sort: SpendingView["sort"];
  dir: SpendingView["dir"];
}[] = [
  { label: "Newest", sort: "date", dir: "desc" },
  { label: "Oldest", sort: "date", dir: "asc" },
  { label: "Largest", sort: "amount", dir: "desc" },
  { label: "Smallest", sort: "amount", dir: "asc" },
  { label: "Shop", sort: "shop", dir: "asc" },
];

export function FilterDialog({
  view,
  today,
  currency,
  budgets,
  categories,
  accounts,
  onApply,
  onClose,
}: {
  view: SpendingView;
  today: string;
  currency: string;
  budgets: readonly { id: string; name: string }[];
  categories: readonly SobraCategory[];
  accounts: readonly SobraAccount[];
  onApply: (view: SpendingView) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(view);
  const [from, setFrom] = useState(
    view.min === undefined ? "" : typed(view.min, currency),
  );
  const [to, setTo] = useState(
    view.max === undefined ? "" : typed(view.max, currency),
  );
  const next: SpendingView = {
    ...draft,
    min: parseMoney(from, currency) ?? undefined,
    max: parseMoney(to, currency) ?? undefined,
  };
  const count = usePaymentCount(spendingRequest(next, today)).data;
  const patch = (change: Partial<SpendingView>) =>
    setDraft({ ...draft, on: undefined, ...change });
  const pick = (
    pressed: boolean,
    label: string,
    onClick: () => void,
  ): ReactNode => (
    <Chip key={label} pressed={pressed} onClick={onClick}>
      {label}
    </Chip>
  );

  return (
    <Dialog
      title="Filters"
      onClose={onClose}
      onSubmit={() => onApply(next)}
      action={
        <button
          type="button"
          className="min-h-11 font-semibold underline decoration-before underline-offset-[3px]"
          onClick={() => {
            setDraft({ ...EMPTY_VIEW, q: view.q });
            setFrom("");
            setTo("");
          }}
        >
          Clear
        </button>
      }
      footer={
        <Button
          type="submit"
          kind="primary"
          className="min-h-[54px]! w-full text-[17px]"
        >
          {count === undefined
            ? "Show payments"
            : count === 0
              ? "No payments match"
              : `Show ${count} payment${count === 1 ? "" : "s"}`}
        </Button>
      }
    >
      <div className="grid gap-7">
        <Group legend="Period">
          {PERIODS.map(({ value, label }) =>
            pick(draft.period === value, label, () => patch({ period: value })),
          )}
          {draft.period === "custom" ? (
            <div className="mt-1 grid w-full grid-cols-2 gap-3">
              <DateField
                label="From"
                value={draft.from}
                onChange={(value) => patch({ from: value })}
              />
              <DateField
                label="To"
                value={draft.to}
                onChange={(value) => patch({ to: value })}
              />
            </div>
          ) : null}
        </Group>
        <Group legend="Show">
          {FLOWS.map(({ value, label }) =>
            pick(draft.flow === value, label, () => patch({ flow: value })),
          )}
        </Group>
        {budgets.length === 0 ? null : (
          <PickerField
            label="Budget"
            value={draft.budget ?? ""}
            onChange={(id) =>
              patch({ budget: id || undefined, category: undefined })
            }
            options={[
              { value: "", label: "All budgets" },
              ...budgets.map(({ id, name }) => ({ value: id, label: name })),
              { value: "none", label: "No budget" },
            ]}
          />
        )}
        <PickerField
          label="Category"
          value={draft.category ?? ""}
          onChange={(id) =>
            patch({ category: id || undefined, budget: undefined })
          }
          options={[
            { value: "", label: "All categories" },
            ...categories.map(categoryOption),
            { value: "none", label: "No category" },
          ]}
        />
        {accounts.length < 2 ? null : (
          <PickerField
            label="Account"
            value={draft.account ?? ""}
            onChange={(id) => patch({ account: id || undefined })}
            options={[
              { value: "", label: "All accounts" },
              ...accounts.map(({ id, name }) => ({ value: id, label: name })),
            ]}
          />
        )}
        <Group legend="Amount">
          <div className="grid w-full grid-cols-2 gap-3">
            <AmountField
              label="From"
              value={from}
              currency={currency}
              onChange={setFrom}
            />
            <AmountField
              label="To"
              value={to}
              currency={currency}
              onChange={setTo}
            />
          </div>
        </Group>
        <Group legend="Sort">
          {SORTS.map(({ label, sort, dir }) =>
            pick(draft.sort === sort && draft.dir === dir, label, () =>
              setDraft({ ...draft, sort, dir }),
            ),
          )}
        </Group>
      </div>
    </Dialog>
  );
}

export function AmountField({
  label,
  value,
  currency,
  onChange,
  onBlur,
  className,
}: {
  label: string;
  value: string;
  currency: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  className?: string;
}) {
  const wrong = value.trim() !== "" && parseMoney(value, currency) === null;
  return (
    <Field
      label={label}
      className={className}
      error={wrong ? "Not an amount" : null}
    >
      <input
        className="control"
        inputMode="decimal"
        placeholder="Any"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
        onKeyDown={(event) => {
          if (event.key === "Enter") onBlur?.();
        }}
      />
    </Field>
  );
}

export function DateField({
  label,
  value,
  onChange,
  className,
}: {
  label: string;
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  className?: string;
}) {
  return (
    <Field label={label} className={className}>
      <input
        type="date"
        className="control"
        value={value ?? ""}
        onChange={(event) => onChange(event.target.value || undefined)}
      />
    </Field>
  );
}
