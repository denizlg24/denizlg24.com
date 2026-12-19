"use client";

import { useSearchParams } from "next/navigation";
import { type RefObject, useCallback, useEffect } from "react";

export type UrlUpdate = Record<string, string | readonly string[] | null>;

/**
 * Filter state that lives in the query string, so a filtered view is a link
 * and Back undoes a filter. Writes go through `history.replaceState`, which
 * Next folds into `useSearchParams` without a navigation.
 */
export function useUrlState() {
  const params = useSearchParams();

  const get = useCallback((key: string) => params.get(key) ?? "", [params]);
  const getAll = useCallback(
    (key: string) => params.getAll(key).filter(Boolean),
    [params],
  );

  const set = useCallback((update: UrlUpdate, push = false) => {
    const next = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(update)) {
      next.delete(key);
      if (value === null) continue;
      if (typeof value === "string") {
        if (value !== "") next.set(key, value);
      } else {
        for (const entry of value) next.append(key, entry);
      }
    }
    const query = next.toString();
    const url = `${window.location.pathname}${query ? `?${query}` : ""}`;
    if (push) window.history.pushState(null, "", url);
    else window.history.replaceState(null, "", url);
  }, []);

  return { get, getAll, set };
}

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

/** `/` focuses the page's primary search field unless something is being typed. */
export function useSlashFocus(
  ref: RefObject<HTMLInputElement | null>,
  enabled = true,
) {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey) return;
      if (isTyping(event.target)) return;
      if (document.querySelector("[role=dialog]")) return;
      event.preventDefault();
      ref.current?.focus();
      ref.current?.select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [ref, enabled]);
}
