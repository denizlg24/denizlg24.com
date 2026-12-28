"use client";

import type {
  SobraAccount,
  SobraAccountPatch,
  SobraConnection,
} from "@repo/schemas/sobra";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { write } from "@/lib/client/api";
import { currencyOptions } from "@/lib/client/currencies";
import { Dialog } from "./dialog";
import { Button, Confirm, Failure, Field, Switch } from "./ui";

export function AccountDialog({
  account,
  onClose,
}: {
  account: SobraAccount;
  onClose: () => void;
}) {
  const [name, setName] = useState(account.name);
  const [shared, setShared] = useState(account.shared);
  const [hidden, setHidden] = useState(account.hidden);
  const [removing, setRemoving] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      write(`accounts/${account.id}`, "PATCH", {
        name: name.trim(),
        shared,
        hidden,
      } satisfies SobraAccountPatch),
    onSuccess: onClose,
  });
  const remove = useMutation({
    mutationFn: () => write(`accounts/${account.id}`, "DELETE"),
    onSuccess: onClose,
  });
  return (
    <Dialog
      title={account.name}
      onClose={onClose}
      onSubmit={() => {
        if (name.trim()) save.mutate();
      }}
      footer={
        <>
          {removing ? null : (
            <Button
              type="submit"
              kind="primary"
              disabled={!name.trim() || save.isPending}
            >
              Save
            </Button>
          )}
          {account.connectionId === null ? (
            <Confirm
              label="Delete"
              question="Delete it with its payments?"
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
      <div className="grid gap-5 md:max-w-md">
        <Field label="Name">
          <input
            className="control"
            maxLength={60}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Switch
          label="Family can see the balance"
          checked={shared}
          onChange={setShared}
        />
        <Switch
          label="Hide"
          note="Left out of every total"
          checked={hidden}
          onChange={setHidden}
        />
      </div>
    </Dialog>
  );
}

export function AddAccount({
  currency,
  onClose,
}: {
  currency: string;
  onClose: () => void;
}) {
  const [name, setName] = useState("Cash");
  const [unit, setUnit] = useState(currency);
  const add = useMutation({
    mutationFn: () =>
      write("accounts", "POST", { name: name.trim(), currency: unit }),
    onSuccess: onClose,
  });
  return (
    <Dialog
      title="Add cash account"
      onClose={onClose}
      onSubmit={() => {
        if (name.trim()) add.mutate();
      }}
      footer={
        <>
          <Button
            type="submit"
            kind="primary"
            disabled={!name.trim() || add.isPending}
          >
            Add
          </Button>
          <Failure error={add.error} />
        </>
      }
    >
      <div className="grid gap-5 md:max-w-md">
        <Field label="Name">
          <input
            data-focus
            className="control"
            maxLength={60}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label="Currency">
          <select
            className="control"
            value={unit}
            onChange={(event) => setUnit(event.target.value)}
          >
            {currencyOptions(currency).map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>
        </Field>
      </div>
    </Dialog>
  );
}

export function DisconnectDialog({
  connection,
  onClose,
}: {
  connection: SobraConnection;
  onClose: () => void;
}) {
  const [forget, setForget] = useState(false);
  const remove = useMutation({
    mutationFn: () =>
      write(`connections/${connection.id}?forget=${forget ? 1 : 0}`, "DELETE"),
    onSuccess: onClose,
  });
  const option = (value: boolean, label: string) => (
    <label className="flex min-h-[54px] items-center gap-3 border-t border-line font-medium last:border-b">
      <input
        type="radio"
        name="forget"
        checked={forget === value}
        onChange={() => setForget(value)}
      />
      {label}
    </label>
  );
  return (
    <Dialog
      title={`Disconnect ${connection.bank}`}
      onClose={onClose}
      onSubmit={() => remove.mutate()}
      footer={
        <>
          <Button type="submit" kind="danger" disabled={remove.isPending}>
            Disconnect
          </Button>
          <Button kind="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Failure error={remove.error} />
        </>
      }
    >
      <fieldset>
        <legend className="sr-only">Payments</legend>
        {option(false, "Keep its accounts and payments")}
        {option(true, "Delete its accounts and payments")}
      </fieldset>
    </Dialog>
  );
}
