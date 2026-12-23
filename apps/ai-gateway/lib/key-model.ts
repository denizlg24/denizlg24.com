import type { CaptureMode, KeyLimits } from "@repo/llm-core/contract";

export interface KeyUsage {
  minute: { requests: number; tokens: number };
  day: { requests: number; tokens: number };
  month: { requests: number; tokens: number };
  /** Queued or running now. */
  live: number;
}

export interface KeyRow extends KeyLimits {
  id: string;
  name: string;
  prefix: string;
  enabled: boolean;
  revokedAt: number | null;
  expiresAt: number | null;
  models: string[];
  capture: CaptureMode;
  priority: number;
  tags: string[];
  notes: string;
  lastUsedAt: number | null;
  createdAt: number;
  usage: KeyUsage;
}

export const KEY_STATES = ["active", "disabled", "expired", "revoked"] as const;
export type KeyState = (typeof KEY_STATES)[number];
export const KEY_STATE_LABEL: Record<KeyState, string> = {
  active: "Active",
  disabled: "Disabled",
  expired: "Expired",
  revoked: "Revoked",
};

export function keyState(
  key: Pick<KeyRow, "enabled" | "revokedAt" | "expiresAt">,
  now: number,
): KeyState {
  if (key.revokedAt !== null) return "revoked";
  if (key.expiresAt !== null && key.expiresAt <= now) return "expired";
  return key.enabled ? "active" : "disabled";
}

export type LimitKey = keyof KeyLimits;

export const LIMITS: readonly {
  key: LimitKey;
  label: string;
  short: string;
}[] = [
  { key: "requestsPerMinute", label: "Requests per minute", short: "req/min" },
  { key: "tokensPerMinute", label: "Tokens per minute", short: "tok/min" },
  { key: "requestsPerDay", label: "Requests per day", short: "req/day" },
  { key: "tokensPerDay", label: "Tokens per day", short: "tok/day" },
  { key: "tokensPerMonth", label: "Tokens per month", short: "tok/month" },
  { key: "maxConcurrent", label: "Concurrent requests", short: "at once" },
  { key: "maxInputTokens", label: "Input tokens per request", short: "in/req" },
  {
    key: "maxOutputTokens",
    label: "Output tokens per request",
    short: "out/req",
  },
];

/** What is used of each limit that fills up; the per-request ones do not. */
export function limitUse(key: KeyRow): {
  key: LimitKey;
  label: string;
  short: string;
  used: number;
  limit: number | null;
}[] {
  const used: Partial<Record<LimitKey, number>> = {
    requestsPerMinute: key.usage.minute.requests,
    tokensPerMinute: key.usage.minute.tokens,
    requestsPerDay: key.usage.day.requests,
    tokensPerDay: key.usage.day.tokens,
    tokensPerMonth: key.usage.month.tokens,
    maxConcurrent: key.usage.live,
  };
  return LIMITS.flatMap((limit) => {
    const value = used[limit.key];
    return value === undefined
      ? []
      : [{ ...limit, used: value, limit: key[limit.key] }];
  });
}
