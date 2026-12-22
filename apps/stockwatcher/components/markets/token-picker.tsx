"use client";

import { X } from "lucide-react";
import { useId, useState } from "react";
import { Input } from "@/components/ui/input";

export type TokenOption = { value: string; detail?: string };

const SHOWN = 8;

/** Several values picked from a list by typing; a pasted, comma-separated list works too. */
export function TokenPicker({
  label,
  options,
  value,
  onChange,
  placeholder,
  max,
}: {
  label: string;
  options: TokenOption[];
  value: string[];
  onChange: (value: string[]) => void;
  placeholder: string;
  max: number;
}) {
  const id = useId();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const needle = text.trim().toUpperCase();
  const full = value.length >= max;
  const known = new Set(options.map((option) => option.value.toUpperCase()));
  const rank = (option: TokenOption) => {
    const key = option.value.toUpperCase();
    if (key === needle) return 0;
    if (key.startsWith(needle)) return 1;
    return key.includes(needle) || option.detail?.toUpperCase().includes(needle)
      ? 2
      : 3;
  };
  const hits =
    open && !full
      ? options
          .filter((option) => !value.includes(option.value))
          .map((option) => ({ option, rank: needle ? rank(option) : 2 }))
          .filter((item) => item.rank < 3)
          .sort((a, b) => a.rank - b.rank)
          .slice(0, SHOWN)
          .map((item) => item.option)
      : [];
  const add = (values: string[]) => {
    onChange([...new Set([...value, ...values])].slice(0, max));
    setText("");
    setActive(0);
  };
  const change = (next: string) => {
    const parts = next.split(/[,;\n]+/).map((part) => part.trim());
    const matched = options.filter((option) =>
      parts.some((part) => part.toUpperCase() === option.value.toUpperCase()),
    );
    if (parts.length > 1 && matched.length) {
      add(matched.map((option) => option.value));
      setText(
        parts
          .filter((part) => part && !known.has(part.toUpperCase()))
          .join(" "),
      );
      return;
    }
    setText(next);
    setActive(0);
    setOpen(true);
  };
  return (
    <div className="token-picker">
      <label htmlFor={id}>{label}</label>
      {value.length ? (
        <ul>
          {value.map((item) => (
            <li key={item} className="chip">
              {item}
              <button
                type="button"
                aria-label={`Remove ${item}`}
                onClick={() =>
                  onChange(value.filter((other) => other !== item))
                }
              >
                <X aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <Input
        id={id}
        role="combobox"
        aria-expanded={hits.length > 0}
        aria-controls={`${id}-list`}
        aria-activedescendant={hits[active] ? `${id}-${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder={full ? `Limit of ${max} reached` : placeholder}
        disabled={full}
        value={text}
        onChange={(event) => change(event.target.value)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
            const step = event.key === "ArrowDown" ? 1 : -1;
            if (hits.length)
              setActive((active + step + hits.length) % hits.length);
          } else if (event.key === "Enter") {
            event.preventDefault();
            if (hits[active]) add([hits[active].value]);
          } else if (event.key === "Backspace" && !text && value.length) {
            onChange(value.slice(0, -1));
          } else if (event.key === "Escape" && hits.length) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {hits.length ? (
        <div className="token-options" id={`${id}-list`} role="listbox">
          {hits.map((option, index) => (
            <div
              key={option.value}
              id={`${id}-${index}`}
              role="option"
              tabIndex={-1}
              aria-selected={index === active}
              onPointerDown={(event) => {
                event.preventDefault();
                add([option.value]);
              }}
              onPointerMove={() => setActive(index)}
            >
              <strong>{option.value}</strong>
              {option.detail ? <span>{option.detail}</span> : null}
            </div>
          ))}
        </div>
      ) : open && needle && !full ? (
        <p className="muted">No match for “{text.trim()}”.</p>
      ) : null}
    </div>
  );
}
