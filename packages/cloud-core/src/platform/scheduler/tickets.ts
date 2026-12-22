import { createHash, randomBytes } from "node:crypto";

import { SCHEDULER_TICKET_TTL_SECONDS } from "@repo/schemas/platform";

export class TicketLimitError extends Error {
  constructor() {
    super("Too many outstanding tickets");
    this.name = "TicketLimitError";
  }
}

export interface SingleUseTicketStoreOptions {
  ttlMs?: number;
  maxOutstanding?: number;
  now?: () => number;
}

interface Stored<B> {
  binding: B;
  expiresAt: number;
}

/**
 * The console's ticket scheme (opaque random token, only its SHA-256 kept,
 * deleted on first read) for a bearer that is not a user session. Held in this
 * process: a restart drops outstanding tickets, which live a minute anyway.
 */
export class SingleUseTicketStore<B> {
  readonly #tickets = new Map<string, Stored<B>>();
  readonly #ttlMs: number;
  readonly #maxOutstanding: number;
  readonly #now: () => number;

  constructor(options: SingleUseTicketStoreOptions = {}) {
    this.#ttlMs = options.ttlMs ?? SCHEDULER_TICKET_TTL_SECONDS * 1_000;
    this.#maxOutstanding = options.maxOutstanding ?? 256;
    this.#now = options.now ?? Date.now;
  }

  static #key(ticket: string): string {
    return createHash("sha256").update(ticket).digest("hex");
  }

  #sweep(): void {
    const now = this.#now();
    for (const [key, stored] of this.#tickets) {
      if (stored.expiresAt <= now) this.#tickets.delete(key);
    }
  }

  mint(binding: B): { ticket: string; expiresAt: Date } {
    this.#sweep();
    if (this.#tickets.size >= this.#maxOutstanding)
      throw new TicketLimitError();
    const ticket = randomBytes(32).toString("base64url");
    const expiresAt = this.#now() + this.#ttlMs;
    this.#tickets.set(SingleUseTicketStore.#key(ticket), {
      binding,
      expiresAt,
    });
    return { ticket, expiresAt: new Date(expiresAt) };
  }

  /** Removes the ticket whether or not it is still valid. */
  consume(ticket: string): B | null {
    const key = SingleUseTicketStore.#key(ticket);
    const stored = this.#tickets.get(key);
    if (!stored) return null;
    this.#tickets.delete(key);
    return stored.expiresAt <= this.#now() ? null : stored.binding;
  }
}
