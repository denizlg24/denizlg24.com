"use client";

import type {
  SobraCadence,
  SobraRecurring,
  SobraRecurringInput,
  SobraRecurringPatch,
} from "@repo/schemas/sobra";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { write } from "@/lib/client/api";
import { currencyOptions } from "@/lib/client/currencies";
import { localToday } from "@/lib/client/dates";
import { parseMoney, typed } from "@/lib/client/money";
import { CategoryField, chose, settleCategory } from "./category-field";
import { Dialog } from "./dialog";
import { Button, Chip, Confirm, Failure, Field, Switch } from "./ui";

export const CADENCES: {
  value: SobraCadence;
  label: string;
  often: string;
}[] = [
  { value: "weekly", label: "Week", often: "weekly" },
  { value: "monthly", label: "Month", often: "monthly" },
  { value: "quarterly", label: "Three months", often: "every three months" },
  { value: "yearly", label: "Year", often: "yearly" },
];

export function BillForm({
  bill,
  direction: startDirection,
  currency,
  onClose,
}: {
  /** Left out to add one. */
  bill?: SobraRecurring;
  direction: "out" | "in";
  currency: string;
  onClose: () => void;
}) {
  const [direction, setDirection] = useState(bill?.direction ?? startDirection);
  const [name, setName] = useState(bill?.name ?? "");
  const [unit, setUnit] = useState(bill?.currency ?? currency);
  const [amount, setAmount] = useState(
    bill ? typed(bill.amountMinor, bill.currency) : "",
  );
  const [cadence, setCadence] = useState(bill?.cadence ?? "monthly");
  const starts = bill?.nextDate ?? bill?.anchorDate;
  const [date, setDate] = useState(() => starts ?? localToday());
  const [ends, setEnds] = useState(bill?.endDate ?? "");
  const [category, setCategory] = useState(chose(bill?.category?.id ?? null));
  const [salary, setSalary] = useState(bill?.salary ?? false);
  const [tried, setTried] = useState(false);
  const [removing, setRemoving] = useState(false);

  const out = direction === "out";
  const minor = parseMoney(amount, unit);
  const wrong = {
    name: name.trim() ? null : "Type a name",
    amount: minor ? null : "Type an amount, like 12,50",
    date: date ? null : "Pick a date",
  };

  const save = useMutation({
    mutationFn: async (amountMinor: number) => {
      const input: SobraRecurringInput = {
        name: name.trim(),
        direction,
        amountMinor,
        currency: unit,
        cadence,
        anchorDate: date,
        endDate: ends || null,
        categoryId: await settleCategory(category),
      };
      if (!bill) return write("recurring", "POST", input);
      const patch: SobraRecurringPatch = {
        ...input,
        // Untouched, the date it was first seen on says more than the next one.
        anchorDate: date === starts ? bill.anchorDate : date,
        salary: !out && salary,
      };
      return write(`recurring/${bill.id}`, "PATCH", patch);
    },
    onSuccess: onClose,
  });
  const pause = useMutation({
    mutationFn: () =>
      write(`recurring/${bill?.id}`, "PATCH", {
        status: bill?.status === "paused" ? "active" : "paused",
      } satisfies SobraRecurringPatch),
    onSuccess: onClose,
  });
  const remove = useMutation({
    mutationFn: () => write(`recurring/${bill?.id}`, "DELETE"),
    onSuccess: onClose,
  });
  const word = bill?.found ? "Dismiss" : "Delete";

  return (
    <Dialog
      title={bill ? bill.name : out ? "Add a bill" : "Add money in"}
      onClose={onClose}
      onSubmit={() => {
        setTried(true);
        if (minor && !wrong.name && !wrong.date) save.mutate(minor);
      }}
      footer={
        <>
          {removing ? null : (
            <>
              <Button type="submit" kind="primary" disabled={save.isPending}>
                {bill ? "Save" : "Add"}
              </Button>
              {bill ? (
                <Button
                  onClick={() => pause.mutate()}
                  disabled={pause.isPending}
                >
                  {bill.status === "paused" ? "Resume" : "Pause"}
                </Button>
              ) : null}
            </>
          )}
          {bill ? (
            <Confirm
              label={word}
              question={`${word} ${bill.name}?`}
              yes={word}
              open={removing}
              setOpen={setRemoving}
              onYes={() => remove.mutate()}
              pending={remove.isPending}
            />
          ) : null}
          <Failure error={save.error ?? pause.error ?? remove.error} />
        </>
      }
    >
      <div className="grid items-start gap-x-8 gap-y-5 md:grid-cols-2">
        {bill ? null : (
          <div className="flex gap-2 md:col-span-2">
            <Chip pressed={out} onClick={() => setDirection("out")}>
              Bill
            </Chip>
            <Chip pressed={!out} onClick={() => setDirection("in")}>
              Money in
            </Chip>
          </div>
        )}
        <Field label="Name" error={tried ? wrong.name : null}>
          <input
            className="control"
            maxLength={60}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <div className="flex items-start gap-2">
          <Field
            label="Amount"
            className="flex-1"
            error={tried ? wrong.amount : null}
          >
            <input
              className="control"
              inputMode="decimal"
              autoComplete="off"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </Field>
          <Field label="Currency" className="w-24">
            <select
              className="control"
              value={unit}
              onChange={(event) => setUnit(event.target.value)}
            >
              {currencyOptions(unit).map(([code]) => (
                <option key={code}>{code}</option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Every">
          <select
            className="control"
            value={cadence}
            onChange={(event) =>
              setCadence(
                CADENCES.find(({ value }) => value === event.target.value)
                  ?.value ?? cadence,
              )
            }
          >
            {CADENCES.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Next date" error={tried ? wrong.date : null}>
          <input
            type="date"
            className="control"
            value={date}
            onChange={(event) => setDate(event.target.value)}
          />
        </Field>
        <CategoryField
          value={category}
          onChange={setCategory}
          kinds={out ? ["spending"] : ["income"]}
        />
        <Field label="Last date, if it ends">
          <input
            type="date"
            className="control"
            value={ends}
            onChange={(event) => setEnds(event.target.value)}
          />
        </Field>
        {bill && !out ? (
          <Switch label="Salary" checked={salary} onChange={setSalary} />
        ) : null}
      </div>
    </Dialog>
  );
}
