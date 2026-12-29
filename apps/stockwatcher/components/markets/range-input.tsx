"use client";

import { useState } from "react";
import { formatAmount, parseAmount } from "@/lib/universe";

export function Bound({
  label,
  placeholder,
  value,
  onChange,
}: {
  label: string;
  placeholder: string;
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  const [text, setText] = useState(() => formatAmount(value));
  const parsed = parseAmount(text);
  // Text that means the same number stays as typed; a change from outside
  // (a preset, a reset) replaces it.
  if (parsed !== undefined && parsed !== value) setText(formatAmount(value));
  return (
    <input
      className="studio-select"
      inputMode="text"
      autoComplete="off"
      placeholder={placeholder}
      aria-label={label}
      aria-invalid={parsed === undefined || undefined}
      title={
        parsed === undefined
          ? "Use a number such as 2B, 500M or 1.5"
          : undefined
      }
      value={text}
      onChange={(event) => {
        setText(event.target.value);
        const next = parseAmount(event.target.value);
        if (next !== undefined) onChange(next);
      }}
    />
  );
}

export type Bounds = { min: number | null; max: number | null };

/** A minimum and maximum that read `2B`, `500M` or `1.5T`. */
export function RangeInput({
  label,
  hint,
  value,
  onChange,
  presets = [],
}: {
  label: string;
  hint?: string;
  value: Bounds;
  onChange: (value: Bounds) => void;
  presets?: readonly (Bounds & { label: string })[];
}) {
  const inverted =
    value.min != null && value.max != null && value.min > value.max;
  return (
    <fieldset className="range-input" data-invalid={inverted || undefined}>
      <legend>
        {label}
        {hint ? <small> {hint}</small> : null}
      </legend>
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
      {inverted ? <p role="alert">The minimum is above the maximum.</p> : null}
      {presets.length ? (
        <div className="range-presets">
          {presets.map((preset) => {
            const on = preset.min === value.min && preset.max === value.max;
            return (
              <button
                key={preset.label}
                type="button"
                className="chip"
                aria-pressed={on}
                onClick={() =>
                  onChange(
                    on
                      ? { min: null, max: null }
                      : { min: preset.min, max: preset.max },
                  )
                }
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      ) : null}
    </fieldset>
  );
}
