"use client";

import {
  type HealthRow,
  healthRowsFromChecks,
  healthRowsFromSnapshot,
} from "./health";
import { ALL, checksQuery, LIVE_MS, snapshotQuery } from "./queries";
import { useQuery } from "./query";

/** The sentinel's rows when it answers, else the control plane's own checks. */
export function useHealthRows(): {
  rows: HealthRow[];
  source: "sentinel" | "control-plane" | null;
} {
  const snapshot = useQuery(snapshotQuery, ALL, { intervalMs: LIVE_MS });
  const checks = useQuery(checksQuery, ALL, { intervalMs: 30_000 });
  if (snapshot.data?.snapshot) {
    return {
      rows: healthRowsFromSnapshot(snapshot.data.snapshot),
      source: "sentinel",
    };
  }
  if (checks.data) {
    return { rows: healthRowsFromChecks(checks.data), source: "control-plane" };
  }
  return { rows: [], source: null };
}
