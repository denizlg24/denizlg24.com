"use client";

import { X } from "lucide-react";
import { useMemo, useState } from "react";
import { Segment } from "@/components/alt/market";
import {
  anyFund,
  type FundFilter,
  type FundGroup,
  type FundList,
  type FundPreset,
  fundChoices,
  fundCriteria,
  fundFields,
  fundFilterSchema,
  fundGroups,
  fundLists,
} from "@/lib/fund-filter";
import type { FundRow } from "@/lib/funds";
import { describeFunds } from "@/lib/universe";
import { Bound, type Bounds } from "./range-input";
import { remembered } from "./use-universe";

type Tab = FundGroup | "all";
const tabs: readonly (readonly [Tab, string])[] = [
  ["descriptive", fundGroups.descriptive],
  ["technical", fundGroups.technical],
  ["etf", fundGroups.etf],
  ["all", "All"],
];
const useTab = remembered<Tab>("descriptive");
const none: Bounds = { min: null, max: null };
const CUSTOM = "custom";

function RangeSelect({
  label,
  value,
  presets,
  onChange,
}: {
  label: string;
  value: Bounds;
  presets: readonly FundPreset[];
  onChange: (value: Bounds) => void;
}) {
  const [custom, setCustom] = useState(false);
  const set = value.min != null || value.max != null;
  const preset = presets.findIndex(
    (item) => item.min === value.min && item.max === value.max,
  );
  const typing = custom || (set && preset < 0);
  return (
    <div className="fund-filter" data-on={set || undefined}>
      <label>
        <span>{label}</span>
        <select
          className="studio-select"
          aria-label={label}
          value={typing ? CUSTOM : preset < 0 ? "" : preset}
          onChange={(event) => {
            const picked = event.target.value;
            setCustom(picked === CUSTOM);
            if (picked === CUSTOM) return;
            const { min, max } = presets[Number(picked || -1)] ?? none;
            onChange({ min, max });
          }}
        >
          <option value="">Any</option>
          {presets.map((item, index) => (
            <option key={item.label} value={index}>
              {item.label}
            </option>
          ))}
          <option value={CUSTOM}>Custom</option>
        </select>
      </label>
      {typing ? (
        <div>
          <Bound
            label={`${label} minimum`}
            placeholder="Min"
            value={value.min}
            onChange={(min) => onChange({ ...value, min })}
          />
          <Bound
            label={`${label} maximum`}
            placeholder="Max"
            value={value.max}
            onChange={(max) => onChange({ ...value, max })}
          />
        </div>
      ) : null}
    </div>
  );
}

/** Picking adds to the list; the chips under the filters take one out again. */
function ListSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: readonly string[];
  options: readonly (readonly [value: string, label: string])[];
  onChange: (value: string[]) => void;
}) {
  const [only] = value;
  return (
    <div className="fund-filter" data-on={value.length > 0 || undefined}>
      <label>
        <span>{label}</span>
        <select
          className="studio-select"
          aria-label={label}
          value=""
          disabled={!options.length && !value.length}
          onChange={(event) =>
            onChange(
              event.target.value === "any"
                ? []
                : [...value, event.target.value],
            )
          }
        >
          <option value="" hidden>
            {value.length > 1
              ? `${value.length} chosen`
              : (options.find(([key]) => key === only)?.[1] ?? only ?? "Any")}
          </option>
          <option value="any">Any</option>
          {options
            .filter(([key]) => !value.includes(key))
            .map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
        </select>
      </label>
    </div>
  );
}

const labels = new Map<string, string>(
  Object.entries(fundChoices).flatMap(([key, choices]) =>
    Object.entries(choices).map(([value, label]) => [`${key}:${value}`, label]),
  ),
);
const labelOf = (key: FundList, value: string) =>
  labels.get(`${key}:${value}`) ?? value;

function tally(rows: FundRow[], read: (row: FundRow) => readonly string[]) {
  const counts = new Map<string, number>();
  for (const row of rows)
    for (const name of new Set(read(row)))
      counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, count]) => [name, `${name} (${count})`] as const);
}

/** The ETF criteria of the universe as dropdowns, with a chip for each in force. */
export function FundFilters({
  filter,
  rows,
  onChange,
}: {
  filter: FundFilter;
  /** Every fund the filters choose from, for the names on offer. */
  rows: FundRow[];
  onChange: (filter: FundFilter) => void;
}) {
  const [tab, setTab] = useTab();
  const options = useMemo(
    (): Record<FundList, readonly (readonly [string, string])[]> => ({
      kinds: Object.entries(fundChoices.kinds),
      income: Object.entries(fundChoices.income),
      options: Object.entries(fundChoices.options),
      exchanges: tally(rows, (row) => row.listings.map((l) => l.exchange)),
      categories: tally(rows, (row) => (row.category ? [row.category] : [])),
      families: tally(rows, (row) => (row.family ? [row.family] : [])),
    }),
    [rows],
  );
  const setList = (key: FundList, value: string[]) =>
    onChange(fundFilterSchema.parse({ ...filter, [key]: value }));
  const shown = (group: FundGroup) => tab === "all" || tab === group;
  const lists = new Set<string>(fundLists.map(({ key }) => key));
  const inForce = fundCriteria(filter);
  return (
    <div className="fund-filters">
      <Segment
        label="Filter group"
        value={tab}
        onChange={setTab}
        options={tabs.map(([key, label]) => {
          const on = [...fundLists, ...fundFields].filter(
            (field) => field.group === key && inForce.includes(field.key),
          ).length;
          return [key, on ? `${label} (${on})` : label];
        })}
      />
      <div className="fund-filter-grid">
        {fundLists
          .filter(({ group }) => shown(group))
          .map(({ key, label }) => (
            <ListSelect
              key={key}
              label={label}
              value={filter[key]}
              options={options[key]}
              onChange={(value) => setList(key, value)}
            />
          ))}
        {fundFields
          .filter(({ group }) => shown(group))
          .map(({ key, label, presets }) => (
            <RangeSelect
              key={key}
              label={label}
              value={filter[key]}
              presets={presets}
              onChange={(value) => onChange({ ...filter, [key]: value })}
            />
          ))}
      </div>
      {inForce.length ? (
        <div className="mkt-criteria">
          {fundLists.flatMap(({ key }) =>
            filter[key].map((item) => (
              <Chip
                key={`${key}:${item}`}
                text={labelOf(key, item)}
                remove={() =>
                  setList(
                    key,
                    filter[key].filter((other) => other !== item),
                  )
                }
              />
            )),
          )}
          {describeFunds(filter)
            .filter(({ key }) => !lists.has(key))
            .map(({ key, text }) => (
              <Chip
                key={key}
                text={text}
                remove={() => onChange({ ...filter, [key]: anyFund[key] })}
              />
            ))}
          <button
            type="button"
            className="chip"
            onClick={() => onChange(anyFund)}
          >
            Clear ETF filters
          </button>
        </div>
      ) : null}
    </div>
  );
}

function Chip({ text, remove }: { text: string; remove: () => void }) {
  return (
    <span className="chip">
      {text}
      <button type="button" aria-label={`Remove ${text}`} onClick={remove}>
        <X aria-hidden />
      </button>
    </span>
  );
}
