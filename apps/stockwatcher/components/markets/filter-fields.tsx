"use client";

import {
  capBands,
  type FilterMetric,
  filterFields,
  type UniverseFilter,
} from "@/lib/universe";
import { type Bounds, RangeInput } from "./range-input";

const least = (label: string, min: number) => ({ label, min, max: null });
const presets: Partial<
  Record<FilterMetric, readonly (Bounds & { label: string })[]>
> = {
  marketCap: capBands,
  price: [least("Over 5", 5), least("Over 20", 20), least("Over 100", 100)],
  averageVolume: [
    least("Over 100K", 100e3),
    least("Over 500K", 500e3),
    least("Over 1M", 1e6),
    least("Over 5M", 5e6),
  ],
  relativeVolume: [least("Over 1.5", 1.5), least("Over 3", 3)],
  dividendYield: [least("Pays", 0.01), least("Over 3", 3)],
};
const hints = {
  usd: "USD",
  shares: "shares",
  percent: "%",
  ratio: "×",
} as const;

export function FilterFields({
  filter,
  onChange,
  only,
}: {
  filter: UniverseFilter;
  onChange: (filter: UniverseFilter) => void;
  only?: readonly FilterMetric[];
}) {
  return filterFields
    .filter(({ key }) => !only || only.includes(key))
    .map(({ key, label, unit }) => (
      <RangeInput
        key={key}
        label={label}
        hint={hints[unit]}
        value={filter[key]}
        presets={presets[key]}
        onChange={(value) => onChange({ ...filter, [key]: value })}
      />
    ));
}
