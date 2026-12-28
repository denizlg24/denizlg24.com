import type { SobraCategory } from "@repo/schemas/sobra";
import type { ReactNode } from "react";
import { useCategories } from "@/api/sobra";
import { type Option, Picker } from "@/ui";

export const categoryOption = (category: SobraCategory): Option => ({
  value: category.id,
  label: category.name,
  detail: category.payments > 0 ? String(category.payments) : undefined,
  tags: [
    category.kind === "income"
      ? "Money in"
      : category.budgetId
        ? "In a budget"
        : "No budget",
  ],
});

export function CategoryPicker({
  open,
  onClose,
  value,
  onChange,
  header,
}: {
  open: boolean;
  onClose: () => void;
  value: string | null;
  onChange: (id: string) => void;
  header?: ReactNode;
}) {
  const categories = useCategories().data ?? [];
  return (
    <Picker
      title="Category"
      open={open}
      onClose={onClose}
      header={header}
      value={value}
      onChange={onChange}
      options={categories.map(categoryOption)}
    />
  );
}
