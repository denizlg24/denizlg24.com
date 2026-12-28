"use client";

import { type SobraCategory, sobraCategory } from "@repo/schemas/sobra";
import { z } from "zod";

import { read, write } from "@/lib/client/api";
import { useCategories } from "@/lib/client/queries";
import { PickerField, type PickerOption } from "./picker";

export interface CategoryChoice {
  id: string | null;
  /** Typed in when none of the others fits. */
  newName: string | null;
}

export const chose = (id: string | null): CategoryChoice => ({
  id,
  newName: null,
});

export function categoryOption(category: SobraCategory): PickerOption {
  return {
    value: category.id,
    label: category.name,
    used: category.payments,
    detail: category.payments > 0 ? String(category.payments) : undefined,
    tags: [
      category.kind === "income"
        ? "Money in"
        : category.budgetId
          ? "In a budget"
          : "No budget",
    ],
  };
}

export function CategoryField({
  value,
  onChange,
  kinds,
  empty = "None",
}: {
  value: CategoryChoice;
  onChange: (value: CategoryChoice) => void;
  kinds: readonly SobraCategory["kind"][];
  empty?: string;
}) {
  const { data = [] } = useCategories();
  return (
    <PickerField
      label="Category"
      value={value.id ?? ""}
      shown={value.newName ?? undefined}
      onChange={(id) => onChange(chose(id || null))}
      onAdd={(newName) => onChange({ id: null, newName })}
      options={[
        { value: "", label: empty },
        ...data
          .filter(
            (category) =>
              kinds.includes(category.kind) || category.id === value.id,
          )
          .map(categoryOption),
      ]}
    />
  );
}

/** Makes the new category if one was typed, and answers with its id. */
export async function settleCategory(
  choice: CategoryChoice,
): Promise<string | null> {
  const name = choice.newName?.trim();
  return name ? addCategory(name) : choice.id;
}

/** A name already in use means that category, not a mistake. */
export async function addCategory(name: string): Promise<string | null> {
  const list = () => read("categories", z.array(sobraCategory));
  const find = (all: SobraCategory[]) =>
    all.find((category) => category.name.toLowerCase() === name.toLowerCase())
      ?.id;
  const held = find(await list());
  if (held) return held;
  await write("categories", "POST", { name });
  return find(await list()) ?? null;
}
