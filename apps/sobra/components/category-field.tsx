"use client";

import { type SobraCategory, sobraCategory } from "@repo/schemas/sobra";
import { z } from "zod";

import { read, write } from "@/lib/client/api";
import { useCategories } from "@/lib/client/queries";
import { Field, focusNow } from "./ui";

export interface CategoryChoice {
  id: string | null;
  /** Typed in when none of the others fits. */
  newName: string | null;
}

export const chose = (id: string | null): CategoryChoice => ({
  id,
  newName: null,
});

const NEW = "new";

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
  const shown = data.filter(
    (category) => kinds.includes(category.kind) || category.id === value.id,
  );
  return (
    <div className="grid gap-3">
      <Field label="Category">
        <select
          className="control"
          value={value.newName === null ? (value.id ?? "") : NEW}
          onChange={(event) => {
            const picked = event.target.value;
            onChange(
              picked === NEW
                ? { id: null, newName: "" }
                : chose(picked || null),
            );
          }}
        >
          <option value="">{empty}</option>
          {shown.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
          <option value={NEW}>New category…</option>
        </select>
      </Field>
      {value.newName === null ? null : (
        <Field label="New category">
          <input
            className="control"
            ref={focusNow}
            maxLength={60}
            value={value.newName}
            onChange={(event) =>
              onChange({ id: null, newName: event.target.value })
            }
          />
        </Field>
      )}
    </div>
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
