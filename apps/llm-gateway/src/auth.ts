import { hashKey, looksLikeKey } from "@repo/llm-core/keys";
import { type ConfigCache, type KeyRow, keyUsable } from "./config";
import { GatewayError } from "./errors";
import type { Metrics } from "./metrics";

const WINDOW_MS = 60_000;
const FAILURES_PER_WINDOW = 30;
const MAX_ADDRESSES = 10_000;

export function invalidKey(): GatewayError {
  return new GatewayError(401, "invalid_api_key", "Invalid API key");
}

export class Authenticator {
  private readonly failures = new Map<
    string,
    { count: number; until: number }
  >();

  constructor(
    private readonly config: ConfigCache,
    private readonly metrics: Metrics,
  ) {}

  private recent(address: string) {
    const entry = this.failures.get(address);
    if (entry && entry.until <= Date.now()) {
      this.failures.delete(address);
      return undefined;
    }
    return entry;
  }

  private refuse(address: string): GatewayError {
    this.metrics.authFailures.add();
    const entry = this.recent(address) ?? {
      count: 0,
      until: Date.now() + WINDOW_MS,
    };
    entry.count++;
    this.failures.set(address, entry);
    if (this.failures.size > MAX_ADDRESSES) {
      const [oldest] = this.failures.keys();
      if (oldest !== undefined) this.failures.delete(oldest);
    }
    if (entry.count <= FAILURES_PER_WINDOW) return invalidKey();
    return new GatewayError(
      429,
      "rate_limit_exceeded",
      "Rate limit exceeded: too many failed keys from this address",
      { retryAfter: Math.ceil((entry.until - Date.now()) / 1000) },
    );
  }

  async authenticate(headers: Headers, address: string): Promise<KeyRow> {
    const bearer = /^Bearer\s+(\S+)$/i.exec(headers.get("authorization") ?? "");
    const secret = bearer?.[1] ?? headers.get("x-api-key") ?? "";
    if (!looksLikeKey(secret)) throw this.refuse(address);
    const hash = hashKey(secret);
    const throttled = (this.recent(address)?.count ?? 0) >= FAILURES_PER_WINDOW;
    if (throttled && !this.config.knows(hash)) throw this.refuse(address);
    const key = await this.config.keyByHash(hash);
    if (!key || !keyUsable(key)) throw this.refuse(address);
    return key;
  }
}
