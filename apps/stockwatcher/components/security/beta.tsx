"use client";

import type { BetaConfig } from "@/lib/beta-config";

export function BetaStudio({
  ticker,
}: {
  ticker: string;
  config: BetaConfig;
  saveConfig: (next: BetaConfig) => Promise<void>;
}) {
  return <p>{ticker}</p>;
}
