"use client";

import type { AltResult } from "@/lib/alt/types";
import type { IbkrBonds } from "@/lib/ibkr-types";
import { useIbkrFeed } from "./shared";

const BONDS_MS = 15_000;
/** The gateway picks a bond per tenor, one country at a time, and answers early. */
const PICKING_MS = 3_000;

export const tenors = [1, 2, 3, 5, 7, 10, 20, 30] as const;

const interval = (latest: AltResult<IbkrBonds> | undefined) =>
  latest?.data.loading ? PICKING_MS : BONDS_MS;

export const useBonds = (params: Record<string, string> | null) =>
  useIbkrFeed<IbkrBonds>("bonds", params, interval);

/** One bond per tenor of a government. */
export const useGovernment = (country: string, enabled: boolean) =>
  useBonds(
    enabled ? { issuer: `GOV-${country}`, tenors: tenors.join(",") } : null,
  );
