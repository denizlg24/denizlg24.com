"use client";

import { Plus } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useSearch } from "@/components/market-widgets";
import { symbolPattern } from "@/lib/universes";

/** An input that suggests securities as you type; Enter takes the highlighted or typed symbol. */
export function SymbolSearch({
  onPick,
  label,
  placeholder,
  exclude = [],
}: {
  onPick: (symbol: string) => void;
  label: string;
  placeholder: string;
  exclude?: string[];
}) {
  const id = useId();
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), 180);
    return () => clearTimeout(timer);
  }, [text]);
  const { data, isLoading } = useSearch(query, open);
  const options =
    open && text.trim()
      ? (data?.instruments ?? [])
          .filter((item) => !exclude.includes(item.symbol))
          .slice(0, 8)
      : [];
  const typed = text.trim().toUpperCase();

  function pick(symbol: string) {
    onPick(symbol);
    setText("");
    setQuery("");
    setActive(-1);
    setOpen(false);
  }

  return (
    <div className="symbol-search">
      <Plus aria-hidden size={12} />
      <input
        role="combobox"
        aria-label={label}
        aria-expanded={options.length > 0}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={options[active] ? `${id}-${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        maxLength={40}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setActive(-1);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setActive(Math.min(options.length - 1, active + 1));
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActive(Math.max(-1, active - 1));
          } else if (event.key === "Escape") {
            setText("");
            setOpen(false);
          } else if (event.key === "Enter") {
            event.preventDefault();
            const chosen = options[active]?.symbol;
            const exact = options.find((item) => item.symbol === typed)?.symbol;
            const symbol = chosen ?? exact ?? options[0]?.symbol ?? typed;
            if (symbolPattern.test(symbol) && !exclude.includes(symbol))
              pick(symbol);
          }
        }}
      />
      {open && text.trim() ? (
        <ul id={`${id}-list`} role="listbox" aria-label={label}>
          {options.map((item, index) => (
            <li
              key={item.symbol}
              id={`${id}-${index}`}
              role="option"
              aria-selected={index === active}
              onMouseEnter={() => setActive(index)}
              onMouseDown={(event) => {
                event.preventDefault();
                pick(item.symbol);
              }}
            >
              <b>{item.symbol}</b>
              <span>{item.name}</span>
              <small>{item.exchange}</small>
            </li>
          ))}
          {!options.length ? (
            <li className="symbol-search-note" role="presentation">
              {isLoading || query !== text.trim()
                ? "Searching"
                : "No match. Enter adds the symbol as typed."}
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}
