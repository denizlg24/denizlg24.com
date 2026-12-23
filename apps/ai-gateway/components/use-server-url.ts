"use client";

import type { UrlUpdate } from "@repo/console/use-url-state";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useTransition } from "react";

/**
 * `useUrlState` for lists the server filters: writes navigate, so the page
 * reads the new query. Several writes in one tick (Clear) build on each other
 * instead of on the address bar, which only changes when the page arrives.
 */
export function useServerUrl(resets: readonly string[] = []) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  const ahead = useRef<URLSearchParams | null>(null);

  useEffect(() => {
    ahead.current = null;
  }, [params]);

  const set = (update: UrlUpdate) => {
    const next = new URLSearchParams(ahead.current ?? params);
    for (const key of resets) next.delete(key);
    for (const [key, value] of Object.entries(update)) {
      next.delete(key);
      if (value === null || value === "") continue;
      if (typeof value === "string") next.set(key, value);
      else for (const entry of value) next.append(key, entry);
    }
    ahead.current = next;
    const query = next.toString();
    startTransition(() => {
      router.replace(query ? `${pathname}?${query}` : pathname, {
        scroll: false,
      });
    });
  };

  return {
    params,
    get: (key: string) => params.get(key) ?? "",
    getAll: (key: string) => params.getAll(key).filter(Boolean),
    set,
    pending,
  };
}
