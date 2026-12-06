import { describe, expect, test } from "bun:test";
import { CONSOLE_TICKET_TTL_SECONDS } from "@repo/schemas/platform";

import {
  type ConsoleTicketBinding,
  ConsoleTicketLimitError,
  ConsoleTicketStore,
} from "./console";

const SITE_ID = "/resourceGroups/alpha/providers/Deniz.Web/sites/alpha-web";
const T0 = Date.parse("2026-12-06T12:00:00.000Z");

/** RFC 7230 token characters: the ticket rides in `Sec-WebSocket-Protocol`. */
const TOKEN_CHARS = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

function binding(
  userId = "user-1",
  overrides: Partial<ConsoleTicketBinding> = {},
): ConsoleTicketBinding {
  return {
    userId,
    siteId: SITE_ID,
    deploymentId: "0b8d2c4e-0000-4000-8000-000000000001",
    containerId: "abcdef0123456789",
    command: ["sh", "-c", "echo hi"],
    cols: 120,
    rows: 40,
    ...overrides,
  };
}

function clock(start = T0) {
  let now = start;
  return {
    now: () => now,
    set(value: number) {
      now = value;
    },
    advance(ms: number) {
      now += ms;
    },
  };
}

describe("ConsoleTicketStore.mint", () => {
  test("issues a ticket that is long, header-safe and carries none of its binding", () => {
    const store = new ConsoleTicketStore({ now: clock().now });
    const { ticket } = store.mint(binding("owner-user-id"));
    expect(ticket.length).toBeGreaterThanOrEqual(22);
    expect(ticket).toMatch(TOKEN_CHARS);
    expect(ticket).not.toContain("owner-user-id");
    expect(ticket).not.toContain("abcdef0123456789");
  });

  test("issues a distinct ticket on every mint, even for an identical binding", () => {
    const store = new ConsoleTicketStore({
      now: clock().now,
      maxOutstanding: 1_000,
      maxPerUser: 1_000,
    });
    const tickets = new Set<string>();
    for (let i = 0; i < 500; i++) tickets.add(store.mint(binding()).ticket);
    expect(tickets.size).toBe(500);
  });

  test("expires a ticket 30 seconds after minting by default", () => {
    const time = clock();
    const store = new ConsoleTicketStore({ now: time.now });
    const { expiresAt } = store.mint(binding());
    expect(CONSOLE_TICKET_TTL_SECONDS).toBe(30);
    expect(expiresAt.getTime()).toBe(T0 + 30_000);
  });

  test("expires a ticket exactly the configured ttl after minting", () => {
    const time = clock();
    const store = new ConsoleTicketStore({ now: time.now, ttlMs: 1_234 });
    time.advance(5_000);
    const { expiresAt } = store.mint(binding());
    expect(expiresAt.getTime()).toBe(T0 + 5_000 + 1_234);
  });
});

describe("ConsoleTicketStore.consume", () => {
  test("returns the binding the ticket was minted for", () => {
    const store = new ConsoleTicketStore({ now: clock().now });
    const minted = binding("user-1", {
      command: undefined,
      cols: undefined,
      rows: undefined,
    });
    const { ticket } = store.mint(minted);
    expect(store.consume(ticket)).toEqual(minted);
  });

  test("returns the binding only once", () => {
    const store = new ConsoleTicketStore({ now: clock().now });
    const { ticket } = store.mint(binding());
    expect(store.consume(ticket)).not.toBeNull();
    expect(store.consume(ticket)).toBeNull();
  });

  test("returns null for a ticket it never issued", () => {
    const store = new ConsoleTicketStore({ now: clock().now });
    store.mint(binding());
    expect(store.consume("not-a-ticket-this-store-issued")).toBeNull();
    expect(store.consume("")).toBeNull();
  });

  test("accepts a ticket one millisecond before its expiry", () => {
    const time = clock();
    const store = new ConsoleTicketStore({ now: time.now });
    const { ticket, expiresAt } = store.mint(binding());
    time.set(expiresAt.getTime() - 1);
    expect(store.consume(ticket)?.containerId).toBe(binding().containerId);
  });

  test("refuses a ticket at exactly its expiry", () => {
    const time = clock();
    const store = new ConsoleTicketStore({ now: time.now });
    const { ticket, expiresAt } = store.mint(binding());
    time.set(expiresAt.getTime());
    expect(store.consume(ticket)).toBeNull();
  });

  test("refuses a ticket past its expiry", () => {
    const time = clock();
    const store = new ConsoleTicketStore({ now: time.now });
    const { ticket } = store.mint(binding());
    time.advance(60_000);
    expect(store.consume(ticket)).toBeNull();
  });

  test("deletes an expired ticket, so it stays refused even if the clock goes back", () => {
    const time = clock();
    const store = new ConsoleTicketStore({ now: time.now });
    const { ticket } = store.mint(binding());
    time.advance(30_000);
    expect(store.consume(ticket)).toBeNull();
    time.set(T0);
    expect(store.consume(ticket)).toBeNull();
  });

  test("a consumed ticket does not unlock any other ticket", () => {
    const store = new ConsoleTicketStore({ now: clock().now });
    const first = store.mint(binding("user-1"));
    const second = store.mint(binding("user-2"));
    expect(store.consume(first.ticket)?.userId).toBe("user-1");
    expect(store.consume(second.ticket)?.userId).toBe("user-2");
  });
});

describe("ConsoleTicketStore limits", () => {
  test("refuses a ninth outstanding ticket for one user", () => {
    const store = new ConsoleTicketStore({ now: clock().now });
    for (let i = 0; i < 8; i++) store.mint(binding("user-1"));
    expect(() => store.mint(binding("user-1"))).toThrow(
      ConsoleTicketLimitError,
    );
  });

  test("one user at the per-user limit does not block another user", () => {
    const store = new ConsoleTicketStore({ now: clock().now });
    for (let i = 0; i < 8; i++) store.mint(binding("user-1"));
    expect(store.mint(binding("user-2")).ticket.length).toBeGreaterThan(0);
  });

  test("refuses a sixty-fifth outstanding ticket across all users", () => {
    const store = new ConsoleTicketStore({ now: clock().now });
    for (let user = 0; user < 8; user++)
      for (let i = 0; i < 8; i++) store.mint(binding(`user-${user}`));
    expect(() => store.mint(binding("user-fresh"))).toThrow(
      ConsoleTicketLimitError,
    );
  });

  test("expired tickets do not count towards the per-user limit", () => {
    const time = clock();
    const store = new ConsoleTicketStore({ now: time.now });
    for (let i = 0; i < 8; i++) store.mint(binding("user-1"));
    time.advance(30_000);
    for (let i = 0; i < 8; i++) store.mint(binding("user-1"));
    expect(() => store.mint(binding("user-1"))).toThrow(
      ConsoleTicketLimitError,
    );
  });

  test("expired tickets do not count towards the overall limit", () => {
    const time = clock();
    const store = new ConsoleTicketStore({ now: time.now });
    for (let user = 0; user < 8; user++)
      for (let i = 0; i < 8; i++) store.mint(binding(`user-${user}`));
    time.advance(30_000);
    expect(store.mint(binding("user-fresh")).ticket.length).toBeGreaterThan(0);
  });

  test("a consumed ticket frees its slot", () => {
    const store = new ConsoleTicketStore({ now: clock().now });
    const tickets: string[] = [];
    for (let i = 0; i < 8; i++) tickets.push(store.mint(binding()).ticket);
    store.consume(tickets[0] ?? "");
    expect(store.mint(binding()).ticket.length).toBeGreaterThan(0);
  });

  test("honours injected limits", () => {
    const store = new ConsoleTicketStore({
      now: clock().now,
      maxPerUser: 1,
      maxOutstanding: 2,
    });
    store.mint(binding("user-1"));
    expect(() => store.mint(binding("user-1"))).toThrow(
      ConsoleTicketLimitError,
    );
    store.mint(binding("user-2"));
    expect(() => store.mint(binding("user-3"))).toThrow(
      ConsoleTicketLimitError,
    );
  });
});
