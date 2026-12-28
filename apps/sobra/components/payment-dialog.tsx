"use client";

import type { SobraPayment, SobraPaymentPatch } from "@repo/schemas/sobra";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { write } from "@/lib/client/api";
import { longDate } from "@/lib/client/dates";
import { euros, paid } from "@/lib/client/money";
import { resettleWithout, usePayment } from "@/lib/client/queries";
import { CategoryField, chose, settleCategory } from "./category-field";
import { Dialog } from "./dialog";
import { Button, Confirm, Failure, Field, Switch, Waiting } from "./ui";

export function PaymentDialog({
  id,
  held,
  currency,
  onClose,
}: {
  id: string;
  /** The row it was opened from, so there is nothing to wait for. */
  held?: SobraPayment;
  currency: string;
  onClose: () => void;
}) {
  const [gone, setGone] = useState(false);
  const query = usePayment(id, !gone);
  const payment = query.data ?? held;
  if (!payment) {
    return (
      <Dialog title="Payment" onClose={onClose}>
        <Waiting error={query.error} retry={() => void query.refetch()} />
      </Dialog>
    );
  }
  return (
    <PaymentForm
      key={payment.id}
      payment={payment}
      currency={currency}
      onClose={onClose}
      onDeleted={() => {
        setGone(true);
        onClose();
      }}
    />
  );
}

function PaymentForm({
  payment,
  currency,
  onClose,
  onDeleted,
}: {
  payment: SobraPayment;
  currency: string;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [category, setCategory] = useState(chose(payment.category?.id ?? null));
  const [always, setAlways] = useState(payment.toCheck);
  const [excluded, setExcluded] = useState(payment.excluded);
  const [shop, setShop] = useState(payment.shop);
  const [note, setNote] = useState(payment.note ?? "");
  const [removing, setRemoving] = useState(false);

  const moved =
    category.newName !== null
      ? category.newName.trim() !== ""
      : category.id !== (payment.category?.id ?? null);
  const placed = category.id !== null || Boolean(category.newName?.trim());

  const client = useQueryClient();
  const save = useMutation({
    mutationFn: async () => {
      const patch: SobraPaymentPatch = {};
      if (moved || (placed && (always || payment.toCheck))) {
        patch.categoryId = await settleCategory(category);
        if (always && patch.categoryId) patch.always = true;
      }
      if (excluded !== payment.excluded) patch.excluded = excluded;
      if (shop.trim() && shop.trim() !== payment.shop) patch.shop = shop.trim();
      if (note.trim() !== (payment.note ?? ""))
        patch.note = note.trim() || null;
      if (Object.keys(patch).length > 0) {
        await write(`payments/${payment.id}`, "PATCH", patch);
      }
    },
    onSuccess: onClose,
  });
  const remove = useMutation({
    mutationFn: () => write(`payments/${payment.id}`, "DELETE"),
    onSuccess: () => {
      onDeleted();
      resettleWithout(client);
    },
    meta: { quiet: true },
  });

  const foreign =
    payment.baseMinor !== null && payment.currency !== currency
      ? euros(Math.abs(payment.amountMinor), payment.currency, { cents: true })
      : null;
  const facts = [
    longDate(payment.date),
    payment.account.name,
    payment.budget?.name,
    payment.bill ? "Bill" : null,
    payment.pending ? "Pending" : null,
    payment.transfer ? "Between your accounts" : null,
  ].filter((fact) => fact);

  return (
    <Dialog
      title={payment.shop}
      onClose={onClose}
      onSubmit={() => save.mutate()}
      footer={
        <>
          {removing ? null : (
            <Button type="submit" kind="primary" disabled={save.isPending}>
              Save
            </Button>
          )}
          {payment.manual ? (
            <Confirm
              label="Delete"
              question="Delete this payment?"
              yes="Delete"
              open={removing}
              setOpen={setRemoving}
              onYes={() => remove.mutate()}
              pending={remove.isPending}
            />
          ) : null}
          <Failure error={save.error ?? remove.error} />
        </>
      }
    >
      <p className="text-[52px] leading-none font-semibold tracking-[-0.035em]">
        {paid(payment, currency)}
      </p>
      <p className="mt-2.5 font-medium">
        {facts.join(", ")}
        {foreign ? <span className="text-muted">, {foreign}</span> : null}
      </p>
      {payment.detail === payment.shop ? null : (
        <p className="mt-1 text-sm break-words text-muted">{payment.detail}</p>
      )}
      <div className="mt-7 grid items-start gap-x-8 gap-y-5 md:grid-cols-2">
        <div>
          <CategoryField
            value={category}
            onChange={setCategory}
            kinds={
              payment.amountMinor > 0 ? ["spending", "income"] : ["spending"]
            }
          />
          <div className="mt-1.5">
            <Switch
              label={`Always for ${payment.shop}`}
              checked={always && placed}
              disabled={!placed}
              onChange={setAlways}
            />
          </div>
        </div>
        <Field label="Name">
          <input
            className="control"
            maxLength={60}
            value={shop}
            onChange={(event) => setShop(event.target.value)}
          />
        </Field>
        <Field label="Note" className="md:col-span-2">
          <textarea
            className="control"
            rows={2}
            maxLength={300}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </Field>
        <Switch
          label="Not spending"
          note="Left out of every total"
          checked={excluded}
          onChange={setExcluded}
        />
      </div>
    </Dialog>
  );
}
