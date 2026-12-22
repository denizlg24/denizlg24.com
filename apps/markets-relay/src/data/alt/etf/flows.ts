import type { EtfFlowDay, Observation } from "./types";

const ratios = [1.5, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, 25, 50];
const splitFactors = [...ratios, ...ratios.map((ratio) => 1 / ratio)];
const near = (value: number, target: number, tolerance: number) =>
  Math.abs(value / target - 1) <= tolerance;

/**
 * The split between two days, or 1. A split moves the share count by its ratio
 * and the NAV by the inverse; creations move the count and leave the NAV alone.
 */
export function splitFactor(previous: Observation, current: Observation) {
  const shares = current[2] / previous[2];
  const nav = previous[1] / current[1];
  return (
    splitFactors.find(
      (factor) => near(nav, factor, 0.12) && near(shares, factor, 0.15),
    ) ?? 1
  );
}

/** Daily rows, oldest first, with creations and redemptions in dollars. */
export function dailyFlows(observations: Observation[]): EtfFlowDay[] {
  const sorted = [...observations].sort((a, b) => a[0].localeCompare(b[0]));
  return sorted.map((current, index) => {
    const [date, nav, sharesOutstanding] = current;
    const previous = sorted[index - 1];
    return {
      date,
      nav,
      sharesOutstanding,
      netAssets: nav * sharesOutstanding,
      flow: previous
        ? (sharesOutstanding - previous[2] * splitFactor(previous, current)) *
          nav
        : null,
    };
  });
}
