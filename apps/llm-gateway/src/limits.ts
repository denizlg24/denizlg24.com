import { usageCounters } from "@repo/llm-core/schema";
import { sql } from "drizzle-orm";
import type { KeyRow } from "./config";
import type { Database } from "./db";
import { GatewayError } from "./errors";

type Window = "minute" | "day" | "month";

function windowStart(window: Window, now: Date): Date {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  if (window === "month") return new Date(Date.UTC(year, month, 1));
  const day = now.getUTCDate();
  if (window === "day") return new Date(Date.UTC(year, month, day));
  return new Date(
    Date.UTC(year, month, day, now.getUTCHours(), now.getUTCMinutes()),
  );
}

function windowEnd(window: Window, start: Date): number {
  if (window === "minute") return start.getTime() + 60_000;
  if (window === "day") return start.getTime() + 86_400_000;
  return Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1);
}

interface Counter {
  requests: number;
  tokens: number;
}

export interface Admission {
  headers: Record<string, string>;
  refund(): Promise<void>;
}

class Refused extends Error {
  constructor(
    readonly error: GatewayError,
    readonly headers: Record<string, string>,
  ) {
    super(error.message);
  }
}

export class LimitError extends GatewayError {
  constructor(
    message: string,
    retryAfter: number,
    readonly headers: Record<string, string> = {},
  ) {
    super(429, "rate_limit_exceeded", message, { retryAfter });
  }
}

function rateHeaders(
  key: KeyRow,
  minute: Counter | undefined,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!minute) return headers;
  if (key.requestsPerMinute !== null) {
    headers["x-ratelimit-limit-requests"] = String(key.requestsPerMinute);
    headers["x-ratelimit-remaining-requests"] = String(
      Math.max(0, key.requestsPerMinute - minute.requests),
    );
  }
  if (key.tokensPerMinute !== null) {
    headers["x-ratelimit-limit-tokens"] = String(key.tokensPerMinute);
    headers["x-ratelimit-remaining-tokens"] = String(
      Math.max(0, key.tokensPerMinute - minute.tokens),
    );
  }
  return headers;
}

export class Limits {
  constructor(private readonly db: Database) {}

  /**
   * Counts the request in every window, then rolls the whole thing back if any
   * limit is over. The upsert's row locks serialise concurrent admissions, in
   * this process and in one overlapping it during a release.
   */
  async admit(
    key: KeyRow,
    windows: readonly Window[] = ["minute", "day", "month"],
  ): Promise<Admission> {
    const now = new Date();
    try {
      const minute = await this.db.transaction(async (tx) => {
        const rows = await tx
          .insert(usageCounters)
          .values(
            windows.map((window) => ({
              keyId: key.id,
              window,
              windowStart: windowStart(window, now),
              requests: 1,
            })),
          )
          .onConflictDoUpdate({
            target: [
              usageCounters.keyId,
              usageCounters.window,
              usageCounters.windowStart,
            ],
            set: { requests: sql`${usageCounters.requests} + 1` },
          })
          .returning();
        const by = new Map(rows.map((row) => [row.window, row]));
        this.check(key, by, windows, now);
        return by.get("minute");
      });
      return {
        headers: rateHeaders(key, minute),
        refund: () => this.refund(key.id, windows, now),
      };
    } catch (error) {
      if (error instanceof Refused) {
        const { message, options } = error.error;
        throw new LimitError(message, options.retryAfter ?? 1, error.headers);
      }
      throw error;
    }
  }

  private check(
    key: KeyRow,
    rows: Map<Window, Counter>,
    windows: readonly Window[],
    now: Date,
  ): void {
    // Requests include this one; tokens are what was used before it.
    const all: {
      window: Window;
      kind: "requests" | "tokens";
      limit: number | null;
      name: string;
    }[] = [
      {
        window: "month",
        kind: "tokens",
        limit: key.tokensPerMonth,
        name: "tokens per month",
      },
      {
        window: "day",
        kind: "requests",
        limit: key.requestsPerDay,
        name: "requests per day",
      },
      {
        window: "day",
        kind: "tokens",
        limit: key.tokensPerDay,
        name: "tokens per day",
      },
      {
        window: "minute",
        kind: "requests",
        limit: key.requestsPerMinute,
        name: "requests per minute",
      },
      {
        window: "minute",
        kind: "tokens",
        limit: key.tokensPerMinute,
        name: "tokens per minute",
      },
    ];
    for (const { window, kind, limit, name } of all) {
      const row = rows.get(window);
      if (limit === null || !row || !windows.includes(window)) continue;
      const over =
        kind === "requests" ? row.requests > limit : row.tokens >= limit;
      if (!over) continue;
      const end = windowEnd(window, windowStart(window, now));
      const minute = rows.get("minute");
      throw new Refused(
        new GatewayError(
          429,
          "rate_limit_exceeded",
          `Rate limit exceeded: ${limit} ${name}`,
          {
            retryAfter: Math.max(1, Math.ceil((end - now.getTime()) / 1000)),
          },
        ),
        rateHeaders(
          key,
          minute && { ...minute, requests: minute.requests - 1 },
        ),
      );
    }
  }

  private async refund(
    keyId: string,
    windows: readonly Window[],
    at: Date,
  ): Promise<void> {
    for (const window of windows) {
      await this.db
        .update(usageCounters)
        .set({ requests: sql`greatest(${usageCounters.requests} - 1, 0)` })
        .where(
          sql`${usageCounters.keyId} = ${keyId} and ${usageCounters.window} = ${window} and ${usageCounters.windowStart} = ${windowStart(window, at).toISOString()}`,
        );
    }
  }

  async charge(keyId: string, tokens: number): Promise<void> {
    if (tokens <= 0) return;
    const now = new Date();
    const windows: Window[] = ["minute", "day", "month"];
    await this.db
      .insert(usageCounters)
      .values(
        windows.map((window) => ({
          keyId,
          window,
          windowStart: windowStart(window, now),
          tokens,
        })),
      )
      .onConflictDoUpdate({
        target: [
          usageCounters.keyId,
          usageCounters.window,
          usageCounters.windowStart,
        ],
        set: { tokens: sql`${usageCounters.tokens} + excluded.tokens` },
      });
  }
}
