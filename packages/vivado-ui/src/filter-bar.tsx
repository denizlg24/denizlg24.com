"use client";

import { Button } from "@repo/ui/button";
import { SearchField } from "@repo/ui/toolbar";
import { cn } from "@repo/ui/utils";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Picker, type PickerOption } from "./picker";
import { useUrlState } from "./use-url-state";

const SEARCH_DEBOUNCE_MS = 200;

/**
 * Search text kept in the query string. The input owns its draft and pushes it
 * after a pause: a controlled input lagging behind the router drops characters.
 */
export function useSearchParam(
  key: string,
): readonly [
  draft: string,
  setDraft: (value: string) => void,
  committed: string,
] {
  const { get, set } = useUrlState();
  const committed = get(key);
  const [draft, setDraft] = useState(committed);
  const pushed = useRef(committed);

  useEffect(() => {
    if (committed === pushed.current) return;
    pushed.current = committed;
    setDraft(committed);
  }, [committed]);

  useEffect(() => {
    if (draft === pushed.current) return;
    const timer = setTimeout(() => {
      pushed.current = draft;
      set({ [key]: draft });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [draft, key, set]);

  return [draft, setDraft, committed];
}

export interface Facet {
  /** The query parameter, and the key of the active value. */
  key: string;
  label: string;
  options: readonly PickerOption[];
}

export function FilterBar({
  searchKey = "q",
  placeholder = "Search",
  facets = [],
  className,
  children,
}: {
  searchKey?: string;
  placeholder?: string;
  facets?: readonly Facet[];
  className?: string;
  children?: ReactNode;
}) {
  const url = useUrlState();
  const [draft, setDraft] = useSearchParam(searchKey);
  const filtered = draft !== "" || facets.some((facet) => url.get(facet.key));
  return (
    <div className={cn("flex flex-wrap items-center gap-1", className)}>
      <SearchField
        value={draft}
        onChange={setDraft}
        placeholder={placeholder}
        className="w-full sm:w-56"
      />
      {facets.map((facet) => {
        const value = url.get(facet.key) || null;
        return (
          <Picker
            key={facet.key}
            variant="quiet"
            label={facet.label}
            placeholder={facet.label}
            value={value}
            options={facet.options}
            clearable
            onChange={(next) => url.set({ [facet.key]: next })}
            className={cn(value && "bg-surface text-accent-strong")}
          />
        );
      })}
      {filtered && facets.length > 0 ? (
        <Button
          variant="ghost"
          size="sm"
          className="font-normal text-muted-foreground"
          onClick={() => {
            setDraft("");
            url.set(
              Object.fromEntries(
                [searchKey, ...facets.map((facet) => facet.key)].map((key) => [
                  key,
                  null,
                ]),
              ),
            );
          }}
        >
          Clear
        </Button>
      ) : null}
      <span className="flex-1" />
      {children}
    </div>
  );
}
