"use client";

import type { SobraPaymentInput } from "@repo/schemas/sobra";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { write } from "@/lib/client/api";
import { currencyOptions } from "@/lib/client/currencies";
import { localToday } from "@/lib/client/dates";
import { parseMoney } from "@/lib/client/money";
import { useAccounts } from "@/lib/client/queries";
import { CategoryField, chose, settleCategory } from "./category-field";
import { Dialog } from "./dialog";
import { Button, Chip, Failure, Field } from "./ui";

export function AddPayment({
  currency,
  onClose,
}: {
  currency: string;
  onClose: () => void;
}) {
  const { data: held } = useAccounts();
  const accounts = (held?.accounts ?? []).filter((account) => !account.hidden);
  // A bank leaves a balance behind when it goes; an account made here has none.
  const cash = accounts.find(
    (account) =>
      account.connectionId === null &&
      account.balanceAt === null &&
      account.currency === currency,
  );

  const [out, setOut] = useState(true);
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState(currency);
  const [shop, setShop] = useState("");
  const [date, setDate] = useState(localToday);
  const [picked, setPicked] = useState<string | null>(null);
  const [category, setCategory] = useState(chose(null));
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);

  const accountId = picked ?? cash?.id ?? "";
  const minor = parseMoney(amount, unit);
  const wrong = {
    amount: minor ? null : "Type an amount, like 12,50",
    shop: shop.trim() ? null : "Type a name",
    date: date ? null : "Pick a date",
  };
  const add = useMutation({
    mutationFn: async (minorAmount: number) => {
      const input: SobraPaymentInput = {
        date,
        shop: shop.trim(),
        amountMinor: out ? -minorAmount : minorAmount,
        currency: unit,
        categoryId: await settleCategory(category),
        note: note.trim() || null,
        ...(accountId ? { accountId } : {}),
      };
      await write("payments", "POST", input);
    },
    onSuccess: onClose,
  });

  return (
    <Dialog
      title="Add a payment"
      onClose={onClose}
      onSubmit={() => {
        setTried(true);
        if (minor && !wrong.shop && !wrong.date) add.mutate(minor);
      }}
      footer={
        <>
          <Button type="submit" kind="primary" disabled={add.isPending}>
            Add payment
          </Button>
          <Failure error={add.error} />
        </>
      }
    >
      <div className="grid items-start gap-x-8 gap-y-5 md:grid-cols-2">
        <div className="flex gap-2 md:col-span-2">
          <Chip pressed={out} onClick={() => setOut(true)}>
            Spending
          </Chip>
          <Chip pressed={!out} onClick={() => setOut(false)}>
            Money in
          </Chip>
        </div>
        <div className="flex items-start gap-2">
          <Field
            label="Amount"
            className="flex-1"
            error={tried ? wrong.amount : null}
          >
            <input
              data-focus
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
              {currencyOptions(currency).map(([code]) => (
                <option key={code}>{code}</option>
              ))}
            </select>
          </Field>
        </div>
        <Field label={out ? "Shop" : "From"} error={tried ? wrong.shop : null}>
          <input
            className="control"
            maxLength={60}
            value={shop}
            onChange={(event) => setShop(event.target.value)}
          />
        </Field>
        <Field label="Date" error={tried ? wrong.date : null}>
          <input
            type="date"
            className="control"
            value={date}
            onChange={(event) => setDate(event.target.value)}
          />
        </Field>
        <Field label="Account">
          <select
            className="control"
            value={accountId}
            onChange={(event) => setPicked(event.target.value)}
          >
            {cash ? null : <option value="">Cash</option>}
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
        </Field>
        <CategoryField
          value={category}
          onChange={setCategory}
          kinds={out ? ["spending"] : ["income", "spending"]}
          empty="Work it out"
        />
        <Field label="Note">
          <input
            className="control"
            maxLength={300}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </Field>
      </div>
    </Dialog>
  );
}
