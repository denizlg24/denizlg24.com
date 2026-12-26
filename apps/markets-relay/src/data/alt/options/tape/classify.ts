import type { Aggressor, Fill } from "./types";

/** ThetaData's trade condition codes that matter for options. */
const SWEEPS = new Set([95, 126, 128]);
/** Spreads, straddles, combos and orders tied to stock. */
const MULTI_LEG = new Set([
  35, 36, 38, 124, 130, 131, 132, 133, 134, 135, 136, 137, 138, 139, 140, 141,
  142, 143, 144, 147,
]);
const CANCELS = new Set([40, 41, 42, 43, 44]);
/** Reported late, so the quote beside them is not the one they traded against. */
const LATE = new Set([2, 5, 6, 13, 15, 26, 27, 28, 57, 65]);
const BUYER = 145;
const SELLER = 146;

export const isSweep = (condition: number) => SWEEPS.has(condition);
export const isMultiLeg = (condition: number) => MULTI_LEG.has(condition);
export const isCancel = (condition: number) => CANCELS.has(condition);

export function aggressorOf({
  condition,
  price,
  bid,
  ask,
}: Pick<Fill, "condition" | "price" | "bid" | "ask">): Aggressor {
  if (condition === BUYER) return "buy";
  if (condition === SELLER) return "sell";
  if (LATE.has(condition) || !(ask > 0) || bid < 0 || ask <= bid) return null;
  if (price >= ask) return "buy";
  if (price <= bid) return "sell";
  return "mid";
}

export const CONTRACT_SIZE = 100;
export const BLOCK_CONTRACTS = 100;
export const BLOCK_PREMIUM = 100_000;
/** One print, not several added up: that is what makes it a block. */
export const isBlock = (size: number, premium: number) =>
  size >= BLOCK_CONTRACTS && premium >= BLOCK_PREMIUM;
