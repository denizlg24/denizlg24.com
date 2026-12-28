import type { ReactNode } from "react";
import { useCategories } from "@/api/sobra";
import { Picker } from "@/ui";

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
      options={categories.map(({ id, name }) => ({ value: id, label: name }))}
    />
  );
}
