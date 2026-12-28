"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useMemo } from "react";

import { readView, type SpendingView, writeView } from "./spending";

function go(search: string, how: "push" | "replace") {
  const url = search ? `?${search}` : window.location.pathname;
  // Next keeps `useSearchParams` in step with these, without a server trip.
  if (how === "push") window.history.pushState(null, "", url);
  else window.history.replaceState(null, "", url);
}

/** The filters and the open payment, both held in the address bar. */
export function useView() {
  const params = useSearchParams();
  const search = params.toString();
  const view = useMemo(() => readView(new URLSearchParams(search)), [search]);
  const setView = useCallback(
    (next: SpendingView, how: "push" | "replace" = "push") =>
      go(writeView(next), how),
    [],
  );
  const openPayment = useCallback(
    (id: string | null) => {
      const next = new URLSearchParams(writeView(view));
      if (id) next.set("payment", id);
      go(next.toString(), id ? "push" : "replace");
    },
    [view],
  );
  return {
    view,
    setView,
    paymentId: params.get("payment"),
    openPayment,
    adding: params.has("add"),
  };
}
