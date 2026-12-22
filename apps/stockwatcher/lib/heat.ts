import type { PerformanceWindow } from "./universe";

/** The move, in percent, that gets the strongest tint: longer windows move further. */
export const heatScale: Record<PerformanceWindow, number> = {
  "1D": 2,
  "1W": 4,
  "1M": 8,
  "3M": 15,
  "6M": 20,
  YTD: 25,
  "1Y": 35,
};

export function heatTone(value: number | null | undefined, strong = 2) {
  if (value == null) return "heat-missing";
  if (value >= strong) return "heat-gain-strong";
  if (value >= strong / 4) return "heat-gain";
  if (value > strong / 100) return "heat-gain-soft";
  if (value <= -strong) return "heat-loss-strong";
  if (value <= -strong / 4) return "heat-loss";
  if (value < -strong / 100) return "heat-loss-soft";
  return "heat-flat";
}
