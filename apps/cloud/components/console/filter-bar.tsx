"use client";

import { Button } from "@repo/ui/button";
import { Kbd } from "@repo/ui/kbd";
import { cn } from "@repo/ui/utils";
import { ChevronDown, SearchIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Combobox, type ComboboxOption } from "./combobox";
import { useSlashFocus } from "./use-url-state";

const SEARCH_DEBOUNCE_MS = 150;

export interface Facet {
  key: string;
  label: string;
  options: readonly ComboboxOption[];
  selected: readonly string[];
  onChange: (value: string[]) => void;
  /** Single choice; the default is any number. */
  single?: boolean;
}

function facetSummary(facet: Facet): string | null {
  if (facet.selected.length === 0) return null;
  if (facet.selected.length > 1) return `${facet.selected.length}`;
  const [only] = facet.selected;
  return (
    facet.options.find((option) => option.value === only)?.label ?? only ?? null
  );
}

export function FacetButton({ facet }: { facet: Facet }) {
  const summary = facetSummary(facet);
  return (
    <Combobox
      options={facet.options}
      value={facet.selected}
      onChange={facet.onChange}
      multiple={!facet.single}
      placeholder={facet.label}
      trigger={
        <Button
          variant="ghost"
          size="sm"
          className={cn(
            "gap-1 px-2 font-normal text-muted-foreground",
            summary && "bg-surface text-accent-strong dark:bg-muted",
          )}
        >
          <span>{facet.label}</span>
          {summary ? (
            <span className="max-w-32 truncate font-medium">{summary}</span>
          ) : null}
          <ChevronDown className="size-3 opacity-60" />
        </Button>
      }
    />
  );
}

/**
 * Search, facet filters and a result count in one row. `primary` binds `/` to
 * the search field; give it to one bar per page.
 */
export function FilterBar({
  query,
  onQueryChange,
  placeholder = "Search",
  facets = [],
  shown,
  total,
  primary = false,
  compact = false,
  children,
  className,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  placeholder?: string;
  facets?: readonly Facet[];
  shown?: number;
  total?: number;
  primary?: boolean;
  /** Tighter, for a bar inside a section rather than at the top of a page. */
  compact?: boolean;
  /** Trailing controls (a sort switch, a view toggle). */
  children?: ReactNode;
  className?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  useSlashFocus(inputRef, primary);
  // The input owns its text and pushes it to the URL after a pause: reading
  // every keystroke back through the router lags, and a lagging controlled
  // input drops characters. A query that changes from outside (Back, a link)
  // replaces the draft.
  const [draft, setDraft] = useState(query);
  const pushed = useRef(query);
  const push = useRef(onQueryChange);
  useEffect(() => {
    push.current = onQueryChange;
  });

  useEffect(() => {
    if (query === pushed.current) return;
    pushed.current = query;
    setDraft(query);
  }, [query]);

  useEffect(() => {
    if (draft === pushed.current) return;
    const timer = setTimeout(() => {
      pushed.current = draft;
      push.current(draft);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [draft]);

  const setNow = (value: string) => {
    setDraft(value);
    pushed.current = value;
    onQueryChange(value);
  };

  const filtered =
    draft !== "" || facets.some((facet) => facet.selected.length > 0);

  return (
    <div
      className={cn(
        "flex min-h-9 flex-wrap items-center gap-x-1 gap-y-2",
        className,
      )}
    >
      <label
        className={cn(
          "flex h-7 items-center gap-1.5 rounded-md bg-surface/70 px-2 transition-colors focus-within:bg-surface dark:bg-surface",
          compact ? "w-44" : "w-full sm:w-64",
        )}
      >
        <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="sr-only">{placeholder}</span>
        <input
          ref={inputRef}
          type="search"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              if (draft) {
                event.stopPropagation();
                setNow("");
              } else {
                event.currentTarget.blur();
              }
            }
          }}
          placeholder={placeholder}
          className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-accent-strong outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
        />
        {draft ? (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => setNow("")}
            className="rounded p-0.5 text-muted-foreground hover:text-accent-strong"
          >
            <XIcon className="size-3" />
          </button>
        ) : primary ? (
          <Kbd className="hidden h-4 min-w-4 bg-background/70 text-[10px] sm:inline-flex dark:bg-background/40">
            /
          </Kbd>
        ) : null}
      </label>
      {facets.map((facet) => (
        <FacetButton key={facet.key} facet={facet} />
      ))}
      {filtered && facets.length > 0 ? (
        <Button
          variant="ghost"
          size="sm"
          className="px-2 font-normal text-muted-foreground"
          onClick={() => {
            setNow("");
            for (const facet of facets) facet.onChange([]);
          }}
        >
          Clear
        </Button>
      ) : null}
      <div className="flex-1" />
      {children}
      {shown !== undefined ? (
        <span
          aria-live="polite"
          className="pl-2 text-xs tabular-nums text-muted-foreground"
        >
          {total !== undefined && shown !== total
            ? `${shown} of ${total}`
            : shown}
        </span>
      ) : null}
    </div>
  );
}
