"use client";

import { currencyOptions } from "@/lib/client/currencies";
import { PickerField } from "./picker";

export function CurrencyField({
  value,
  onChange,
  short = false,
}: {
  value: string;
  onChange: (code: string) => void;
  /** Beside an amount, where only the code fits. */
  short?: boolean;
}) {
  return (
    <PickerField
      label="Currency"
      className={short ? "w-24" : undefined}
      value={value}
      shown={short ? value : undefined}
      onChange={onChange}
      options={currencyOptions(value).map(([code, name]) => ({
        value: code,
        label: name === code ? code : `${name}, ${code}`,
      }))}
    />
  );
}
