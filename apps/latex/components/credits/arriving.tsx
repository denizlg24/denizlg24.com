"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { getJson } from "@/lib/api";
import {
  ARRIVALS,
  type Arrival,
  awaitArrival,
  type CheckoutRead,
} from "@/lib/billing/arrival";

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Stripe tells the server first, and usually within a second or two. */
export function Arriving({ session }: { session: string }) {
  const router = useRouter();
  const [arrival, setArrival] = useState<Arrival | null>(null);
  useEffect(() => {
    let live = true;
    void awaitArrival(
      () => getJson<CheckoutRead>(`/api/billing/session?id=${session}`),
      wait,
    ).then((found) => {
      if (!live) return;
      setArrival(found);
      if (found === "added") router.refresh();
    });
    return () => {
      live = false;
    };
  }, [session, router]);
  return (
    <p className="arriving" role="status">
      {arrival ? ARRIVALS[arrival] : "Waiting for Stripe to confirm…"}
    </p>
  );
}
