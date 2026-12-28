"use client";

import type { SobraCategory } from "@repo/schemas/sobra";
import { useMutation } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";

import { write } from "@/lib/client/api";
import { useBudgets, useCategories } from "@/lib/client/queries";
import { BudgetTabs } from "./budget-tabs";
import { Dialog } from "./dialog";
import { Button, Failure, Field, Waiting } from "./ui";

export function Categories() {
  const { data, error, refetch } = useCategories();
  const budgets = useBudgets().data?.budgets ?? [];
  const [name, setName] = useState("");
  const [open, setOpen] = useState<SobraCategory | null>(null);
  const add = useMutation({
    mutationFn: () => write("categories", "POST", { name: name.trim() }),
    onSuccess: () => setName(""),
  });

  return (
    <>
      <h1 className="sr-only">Categories</h1>
      <BudgetTabs />
      {data ? (
        <div className="max-w-3xl">
          <form
            className="mb-6"
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim()) add.mutate();
            }}
          >
            <div className="flex items-end gap-2">
              <Field label="New category" className="flex-1 md:max-w-sm">
                <input
                  className="control"
                  maxLength={60}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Button type="submit" disabled={!name.trim() || add.isPending}>
                Add
              </Button>
            </div>
            <div className="pt-2">
              <Failure error={add.error} />
            </div>
          </form>
          <table className="w-full border-separate border-spacing-0">
            <thead className="text-left text-sm text-muted">
              <tr>
                <th
                  scope="col"
                  className="border-b border-line py-2 font-medium"
                >
                  Category
                </th>
                <th
                  scope="col"
                  className="border-b border-line py-2 font-medium max-sm:hidden"
                >
                  Budget
                </th>
                <th
                  scope="col"
                  className="border-b border-line py-2 text-right font-medium"
                >
                  Payments
                </th>
                <th scope="col" className="w-20 border-b border-line">
                  <span className="sr-only">Edit</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.map((category) => {
                const budget = budgets.find(
                  (held) => held.id === category.budgetId,
                )?.name;
                return (
                  <tr key={category.id}>
                    <th
                      scope="row"
                      className="border-b border-line py-1.5 pr-3 text-left font-semibold"
                    >
                      {category.name}
                      {budget && budget !== category.name ? (
                        <span className="block text-sm font-normal text-muted sm:hidden">
                          {budget}
                        </span>
                      ) : null}
                    </th>
                    <td className="border-b border-line pr-3 max-sm:hidden">
                      {category.kind === "income" ? (
                        <span className="text-muted">Money in</span>
                      ) : (
                        (budget ?? <span className="text-muted">–</span>)
                      )}
                    </td>
                    <td className="border-b border-line text-right tabular-nums">
                      <Link
                        href={`/spending?period=all&category=${category.id}${category.kind === "income" ? "&flow=in" : ""}`}
                        className="underline decoration-before underline-offset-[3px] hover:decoration-ink"
                      >
                        {category.payments}
                      </Link>
                    </td>
                    <td className="border-b border-line text-right">
                      <Button
                        kind="quiet"
                        aria-label={`Edit ${category.name}`}
                        onClick={() => setOpen(category)}
                      >
                        Edit
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <Waiting error={error} retry={() => void refetch()} />
      )}
      {open && data ? (
        <CategoryDialog
          category={open}
          others={data.filter(
            (other) => other.id !== open.id && other.kind === open.kind,
          )}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}

function CategoryDialog({
  category,
  others,
  onClose,
}: {
  category: SobraCategory;
  others: readonly SobraCategory[];
  onClose: () => void;
}) {
  const [name, setName] = useState(category.name);
  const [removing, setRemoving] = useState(false);
  const [moveTo, setMoveTo] = useState("");
  const rename = useMutation({
    mutationFn: () =>
      write(`categories/${category.id}`, "PATCH", { name: name.trim() }),
    onSuccess: onClose,
  });
  const remove = useMutation({
    mutationFn: () =>
      write(`categories/${category.id}`, "DELETE", { moveTo: moveTo || null }),
    onSuccess: onClose,
  });

  if (removing) {
    return (
      <Dialog
        title={`Delete ${category.name}`}
        onClose={onClose}
        onSubmit={() => remove.mutate()}
        footer={
          <>
            <Button type="submit" kind="danger" disabled={remove.isPending}>
              Delete
            </Button>
            <Button kind="quiet" onClick={() => setRemoving(false)}>
              Cancel
            </Button>
            <Failure error={remove.error} />
          </>
        }
      >
        <Field
          label={`Move its ${category.payments} payment${category.payments === 1 ? "" : "s"} to`}
        >
          <select
            className="control"
            value={moveTo}
            onChange={(event) => setMoveTo(event.target.value)}
          >
            <option value="">Work each one out again</option>
            {others.map((other) => (
              <option key={other.id} value={other.id}>
                {other.name}
              </option>
            ))}
          </select>
        </Field>
      </Dialog>
    );
  }
  return (
    <Dialog
      title={category.name}
      onClose={onClose}
      onSubmit={() => {
        if (name.trim() === category.name) onClose();
        else if (name.trim()) rename.mutate();
      }}
      footer={
        <>
          <Button
            type="submit"
            kind="primary"
            disabled={!name.trim() || rename.isPending}
          >
            Save
          </Button>
          {category.kind === "income" ? null : (
            <Button
              kind="quiet"
              className="text-over"
              onClick={() => setRemoving(true)}
            >
              Delete
            </Button>
          )}
          <Failure error={rename.error} />
        </>
      }
    >
      <Field label="Name">
        <input
          data-focus
          className="control"
          maxLength={60}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
    </Dialog>
  );
}
