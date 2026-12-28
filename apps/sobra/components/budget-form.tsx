"use client";

import type {
  SobraBudgetInput,
  SobraBudgetStatus,
  SobraRollover,
} from "@repo/schemas/sobra";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { write } from "@/lib/client/api";
import { euros, parseMoney, typed } from "@/lib/client/money";
import {
  resettleWithout,
  useBudgets,
  useCategories,
  useSuggestions,
} from "@/lib/client/queries";
import { addCategory } from "./category-field";
import { Dialog } from "./dialog";
import { Button, Chip, Confirm, Failure, Field, focusNow, Group } from "./ui";

const ROLLOVERS: { value: SobraRollover; label: string }[] = [
  { value: "none", label: "Nothing" },
  { value: "surplus", label: "What is left" },
  { value: "both", label: "What is left or over" },
];

export function BudgetForm({
  budget,
  currency,
  onClose,
  onDeleted,
}: {
  /** Left out to make a new one. */
  budget?: SobraBudgetStatus;
  currency: string;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const categories = (useCategories().data ?? []).filter(
    (category) => category.kind === "spending",
  );
  const budgets = useBudgets().data?.budgets ?? [];
  const suggestions = useSuggestions().data ?? [];
  const [name, setName] = useState(budget?.name ?? "");
  const [limit, setLimit] = useState(
    budget ? typed(budget.limitMinor, currency) : "",
  );
  const [rollover, setRollover] = useState<SobraRollover>(
    budget?.rollover ?? "none",
  );
  const [chosen, setChosen] = useState<readonly string[]>(
    budget?.categories.map((category) => category.id) ?? [],
  );
  const [fresh, setFresh] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [removing, setRemoving] = useState(false);

  const only = chosen.length === 1 ? chosen[0] : undefined;
  const shownName =
    name.trim() ||
    (categories.find((category) => category.id === only)?.name ?? "");
  const limitMinor = parseMoney(limit, currency);
  const usual = suggestions
    .filter((row) => row.categoryIds.every((id) => chosen.includes(id)))
    .reduce((sum, row) => sum + row.averageMinor, 0);
  const wrong = {
    name: shownName ? null : "Type a name",
    limit: limitMinor ? null : "Type an amount, like 250",
    categories: chosen.length > 0 ? null : "Pick at least one",
  };

  const client = useQueryClient();
  const save = useMutation({
    mutationFn: (input: SobraBudgetInput) =>
      budget
        ? write(`budgets/${budget.id}`, "PATCH", input)
        : write("budgets", "POST", input),
    onSuccess: onClose,
  });
  const make = useMutation({
    mutationFn: (typedName: string) => addCategory(typedName),
    onSuccess: (id) => {
      setFresh(null);
      if (id && !chosen.includes(id)) setChosen([...chosen, id]);
    },
  });
  const remove = useMutation({
    mutationFn: () => write(`budgets/${budget?.id}`, "DELETE"),
    onSuccess: () => {
      (onDeleted ?? onClose)();
      resettleWithout(client);
    },
    meta: { quiet: true },
  });

  return (
    <Dialog
      title={budget ? `Edit ${budget.name}` : "Add a budget"}
      onClose={onClose}
      onSubmit={() => {
        setTried(true);
        if (!limitMinor || wrong.name || wrong.categories) return;
        save.mutate({
          name: shownName,
          limitMinor,
          rollover,
          categoryIds: [...chosen],
        });
      }}
      footer={
        <>
          {removing ? null : (
            <Button type="submit" kind="primary" disabled={save.isPending}>
              {budget ? "Save" : "Add budget"}
            </Button>
          )}
          {budget ? (
            <Confirm
              label="Delete"
              question={`Delete ${budget.name}? Its payments stay.`}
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
      <div className="grid gap-7">
        <Group legend="Categories">
          {categories.map((category) => {
            const holder =
              category.budgetId && category.budgetId !== budget?.id
                ? budgets.find((other) => other.id === category.budgetId)
                : undefined;
            const pressed = chosen.includes(category.id);
            return (
              <Chip
                key={category.id}
                pressed={pressed}
                disabled={holder !== undefined}
                onClick={() =>
                  setChosen(
                    pressed
                      ? chosen.filter((id) => id !== category.id)
                      : [...chosen, category.id],
                  )
                }
              >
                {category.name}
                {holder && holder.name !== category.name ? (
                  <span className="font-normal"> in {holder.name}</span>
                ) : null}
              </Chip>
            );
          })}
          {fresh === null ? (
            <Button kind="quiet" onClick={() => setFresh("")} className="px-2">
              New category
            </Button>
          ) : (
            <div className="flex w-full items-end gap-2 md:w-80">
              <Field label="New category" className="flex-1">
                <input
                  ref={focusNow}
                  className="control"
                  maxLength={60}
                  value={fresh}
                  onChange={(event) => setFresh(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    if (fresh.trim()) make.mutate(fresh.trim());
                  }}
                />
              </Field>
              <Button
                disabled={!fresh.trim() || make.isPending}
                onClick={() => make.mutate(fresh.trim())}
              >
                Add
              </Button>
            </div>
          )}
          {tried && wrong.categories ? (
            <p role="alert" className="w-full text-sm font-medium text-over">
              {wrong.categories}
            </p>
          ) : null}
          <Failure error={make.error} />
        </Group>
        <div className="grid items-start gap-x-8 gap-y-5 md:grid-cols-2">
          <Field label="Name" error={tried ? wrong.name : null}>
            <input
              className="control"
              maxLength={60}
              placeholder={shownName}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field
            label="A month"
            error={tried ? wrong.limit : null}
            hint={
              usual > 0 ? `${euros(usual, currency)} on average` : undefined
            }
          >
            <input
              className="control"
              inputMode="decimal"
              autoComplete="off"
              value={limit}
              onChange={(event) => setLimit(event.target.value)}
            />
          </Field>
        </div>
        <Group legend="Carry over to next month">
          {ROLLOVERS.map(({ value, label }) => (
            <Chip
              key={value}
              pressed={rollover === value}
              onClick={() => setRollover(value)}
            >
              {label}
            </Chip>
          ))}
        </Group>
      </div>
    </Dialog>
  );
}
