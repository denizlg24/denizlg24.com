import type { Job } from "@/lib/ai/choice";

export type CreditKind = "purchase" | "refund" | "assistant" | "completions";

export interface CreditDetails {
  /** What was paid or returned, in the currency's smallest unit. */
  money?: number;
  currency?: string;
  /** What the day's use cost us, in US dollars. */
  cost?: number;
  /** How many answers the day's use was. */
  answers?: number;
}

export type CreditJob = Job;

export interface Pack {
  /** The Stripe price that is sold. */
  id: string;
  credits: number;
  amount: number;
  currency: string;
}

/** Thousandths of a credit in a credit. A credit is one US cent. */
export const PER_CREDIT = 1_000;
