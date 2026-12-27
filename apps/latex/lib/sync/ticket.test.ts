import { describe, expect, test } from "bun:test";
import { sign } from "@/lib/secret";
import { issueTicket, readTicket } from "@/lib/sync/ticket";

process.env.LATEX_SECRET ??= "0123456789012345678901234567890123456789";

const NOW = Date.UTC(2026, 11, 27, 12);
const holder = {
  project: "3f2b8c1e-5d4a-4c6b-9e7f-1a2b3c4d5e6f",
  person: "person-1",
  name: "Zé Ninguém",
};

describe("tickets", () => {
  test("a fresh ticket names its project and person", () => {
    expect(readTicket(issueTicket(holder, NOW), NOW)).toMatchObject(holder);
  });

  test("a ticket issued now is good now without naming a time", () => {
    expect(readTicket(issueTicket(holder))).toMatchObject(holder);
  });

  test("a ticket is good for 60 seconds and not after", () => {
    const ticket = issueTicket(holder, NOW);
    expect(readTicket(ticket, NOW + 59_999)).toMatchObject(holder);
    expect(readTicket(ticket, NOW + 60_001)).toBeNull();
    expect(readTicket(ticket, NOW + 86_400_000)).toBeNull();
  });

  test("a ticket changed anywhere is refused", () => {
    const ticket = issueTicket(holder, NOW);
    for (let at = 0; at < ticket.length - 1; at++) {
      const other = ticket[at] === "A" ? "B" : "A";
      const changed = ticket.slice(0, at) + other + ticket.slice(at + 1);
      expect(readTicket(changed, NOW)).toBeNull();
    }
  });

  test.each(["", ".", "garbage", "a.b", "a.b.c", "{}", "😀"])(
    "%j is not a ticket",
    (token) => {
      expect(readTicket(token, NOW)).toBeNull();
    },
  );

  test("something signed for another purpose is not a ticket", () => {
    const payload = JSON.stringify({ ...holder, until: NOW + 30_000 });
    expect(readTicket(sign("something-else", payload), NOW)).toBeNull();
  });
});
