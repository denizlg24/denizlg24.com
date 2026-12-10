import { describe, expect, test } from "bun:test";

import { SingleUseTicketStore, truncateUtf8 } from "../index";

interface Binding {
  resourceId: string;
  containerId: string;
  command: string[];
}

const BINDING: Binding = {
  resourceId: "/resourceGroups/acme/providers/Deniz.Scheduler/jobs/sweep",
  containerId: "0123456789ab",
  command: ["bun", "run", "sweep"],
};

const T0 = Date.parse("2026-12-10T12:00:00.000Z");

function storeAt(clock: { now: number }): SingleUseTicketStore<Binding> {
  return new SingleUseTicketStore<Binding>({ now: () => clock.now });
}

describe("SingleUseTicketStore", () => {
  test("a fresh ticket returns its binding", () => {
    const clock = { now: T0 };
    const store = storeAt(clock);
    const { ticket } = store.mint(BINDING);
    expect(store.consume(ticket)).toEqual(BINDING);
  });

  test("a ticket is valid only once", () => {
    const clock = { now: T0 };
    const store = storeAt(clock);
    const { ticket } = store.mint(BINDING);
    store.consume(ticket);
    expect(store.consume(ticket)).toBeNull();
  });

  test("a ticket expires 60 seconds after minting", () => {
    const clock = { now: T0 };
    const store = storeAt(clock);
    const { expiresAt } = store.mint(BINDING);
    expect(expiresAt.getTime()).toBe(T0 + 60_000);
  });

  test("a ticket used just inside 60 seconds is accepted", () => {
    const clock = { now: T0 };
    const store = storeAt(clock);
    const { ticket } = store.mint(BINDING);
    clock.now = T0 + 59_999;
    expect(store.consume(ticket)).toEqual(BINDING);
  });

  test("a ticket used after 60 seconds is refused", () => {
    const clock = { now: T0 };
    const store = storeAt(clock);
    const { ticket } = store.mint(BINDING);
    clock.now = T0 + 60_001;
    expect(store.consume(ticket)).toBeNull();
  });

  test("an expired ticket stays refused when the clock is not rewound", () => {
    const clock = { now: T0 };
    const store = storeAt(clock);
    const { ticket } = store.mint(BINDING);
    clock.now = T0 + 120_000;
    expect(store.consume(ticket)).toBeNull();
    expect(store.consume(ticket)).toBeNull();
  });

  test("an unknown ticket is refused", () => {
    const store = storeAt({ now: T0 });
    store.mint(BINDING);
    expect(store.consume("not-a-ticket")).toBeNull();
  });

  test("an empty ticket is refused", () => {
    const store = storeAt({ now: T0 });
    store.mint(BINDING);
    expect(store.consume("")).toBeNull();
  });

  test("two tickets are distinct and carry their own bindings", () => {
    const store = storeAt({ now: T0 });
    const other: Binding = { ...BINDING, containerId: "fedcba987654" };
    const first = store.mint(BINDING);
    const second = store.mint(other);
    expect(first.ticket).not.toBe(second.ticket);
    expect(store.consume(second.ticket)).toEqual(other);
    expect(store.consume(first.ticket)).toEqual(BINDING);
  });

  test("consuming one ticket leaves another usable", () => {
    const store = storeAt({ now: T0 });
    const first = store.mint(BINDING);
    const second = store.mint(BINDING);
    store.consume(first.ticket);
    expect(store.consume(second.ticket)).toEqual(BINDING);
  });

  test("a ticket is unguessable: long and not derived from the binding", () => {
    const store = storeAt({ now: T0 });
    const first = store.mint(BINDING);
    const second = store.mint(BINDING);
    expect(first.ticket.length).toBeGreaterThanOrEqual(32);
    expect(first.ticket).not.toContain(BINDING.containerId);
    expect(first.ticket).not.toBe(second.ticket);
  });
});

const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).length;

describe("truncateUtf8", () => {
  test("text under the limit is unchanged", () => {
    expect(truncateUtf8("hello", 10)).toBe("hello");
  });

  test("text exactly at the limit is unchanged", () => {
    expect(truncateUtf8("hello", 5)).toBe("hello");
  });

  test("ASCII is cut at the byte limit", () => {
    expect(truncateUtf8("hello world", 5)).toBe("hello");
  });

  test("a 2-byte character that would straddle the limit is dropped whole", () => {
    // "a" is 1 byte, "é" is 2.
    expect(truncateUtf8("aé", 2)).toBe("a");
  });

  test("a 3-byte character that would straddle the limit is dropped whole", () => {
    // "€" is 3 bytes: 4 bytes fit one and a third.
    expect(truncateUtf8("€€", 4)).toBe("€");
    expect(truncateUtf8("€€", 5)).toBe("€");
    expect(truncateUtf8("€€", 6)).toBe("€€");
  });

  test("a 4-byte character is never split", () => {
    expect(truncateUtf8("😀", 3)).toBe("");
    expect(truncateUtf8("x😀y", 4)).toBe("x");
    expect(truncateUtf8("x😀y", 5)).toBe("x😀");
  });

  test("a zero limit gives an empty string", () => {
    expect(truncateUtf8("abc", 0)).toBe("");
  });

  test("the default limit is 16 KB", () => {
    expect(truncateUtf8("a".repeat(20_000))).toBe("a".repeat(16_384));
    expect(truncateUtf8("a".repeat(16_384))).toBe("a".repeat(16_384));
  });

  test("the result is the longest prefix that fits, for mixed text", () => {
    const text = "aé€😀".repeat(50);
    for (const limit of [1, 2, 3, 7, 10, 11, 99, 100, 101]) {
      const out = truncateUtf8(text, limit);
      expect(text.startsWith(out)).toBe(true);
      expect(bytes(out)).toBeLessThanOrEqual(limit);
      const rest = text.slice(out.length);
      const nextChar = String.fromCodePoint(rest.codePointAt(0) ?? 0);
      if (rest.length > 0) {
        expect(bytes(out) + bytes(nextChar)).toBeGreaterThan(limit);
      }
      expect(out).not.toContain("�");
    }
  });
});
