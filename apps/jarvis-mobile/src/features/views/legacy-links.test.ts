import { describe, expect, test } from "bun:test";
import { type LegacyTarget, legacyTarget } from "./legacy-links";

const homeAsking = (target: LegacyTarget, ...words: string[]) => {
  expect(target.href).toBe("/");
  expect(target.say).not.toBeNull();
  const said = (target.say ?? "").toLowerCase();
  for (const word of words) expect(said).toContain(word.toLowerCase());
};

describe("legacyTarget: today and calendar", () => {
  test("/today asks Jarvis about my day", () => {
    homeAsking(legacyTarget("/today", {}), "my day");
  });

  test("/calendar asks for my calendar", () => {
    homeAsking(legacyTarget("/calendar", {}), "my calendar");
  });

  test("/calendar/course/<id> asks about that course", () => {
    homeAsking(legacyTarget("/calendar/course/c-481", {}), "course", "c-481");
  });

  test("/event with an id param asks about that calendar event", () => {
    homeAsking(
      legacyTarget("/event", { id: "evt_92" }),
      "calendar event",
      "evt_92",
    );
  });
});

describe("legacyTarget: money", () => {
  test("/money?view=budget asks for my budget", () => {
    homeAsking(legacyTarget("/money", { view: "budget" }), "my budget");
  });

  test("/money/envelope/<x> asks for my budget", () => {
    homeAsking(legacyTarget("/money/envelope/groceries", {}), "my budget");
  });

  test("/money?view=markets asks for the watchlist", () => {
    homeAsking(legacyTarget("/money", { view: "markets" }), "watchlist");
  });

  test("/money/portfolio/<id> asks about that portfolio", () => {
    homeAsking(legacyTarget("/money/portfolio/pf-7", {}), "portfolio", "pf-7");
  });

  test("plain /money asks about finances", () => {
    homeAsking(legacyTarget("/money", {}), "finances");
  });
});

describe("legacyTarget: inbox", () => {
  test("/inbox?view=triage asks for triage", () => {
    homeAsking(legacyTarget("/inbox", { view: "triage" }), "triage");
  });

  test("/inbox/triage/<x> asks for triage", () => {
    homeAsking(legacyTarget("/inbox/triage/t-3", {}), "triage");
  });

  test("/inbox?view=comments asks for comments", () => {
    homeAsking(legacyTarget("/inbox", { view: "comments" }), "comments");
  });

  test("/inbox/contact/<id> asks about that contact", () => {
    homeAsking(
      legacyTarget("/inbox/contact/ticket-55", {}),
      "contact",
      "ticket-55",
    );
  });

  test("plain /inbox asks for the inbox", () => {
    homeAsking(legacyTarget("/inbox", {}), "inbox");
  });
});

describe("legacyTarget: hours", () => {
  test("/hours asks about hours", () => {
    homeAsking(legacyTarget("/hours", {}), "hours");
  });

  test("/hours/<anything> asks about hours", () => {
    homeAsking(legacyTarget("/hours/week/2026-49", {}), "hours");
  });

  test("/hours/pay asks about pay", () => {
    homeAsking(legacyTarget("/hours/pay", {}), "pay");
  });
});

describe("legacyTarget: more", () => {
  test("/more/note/<id> asks about that note", () => {
    homeAsking(legacyTarget("/more/note/n-12", {}), "note", "n-12");
  });

  test("/more/run/<id> asks about that agent run", () => {
    homeAsking(legacyTarget("/more/run/run-8", {}), "agent run", "run-8");
  });

  test("/more/memory asks about memory", () => {
    homeAsking(legacyTarget("/more/memory", {}), "memor");
  });

  test("/more/resources asks about resources", () => {
    homeAsking(legacyTarget("/more/resources", {}), "resources");
  });

  test("/more/board asks about the board", () => {
    homeAsking(legacyTarget("/more/board", {}), "board");
  });

  test("/more/tasks asks about tasks", () => {
    homeAsking(legacyTarget("/more/tasks", {}), "tasks");
  });
});

describe("legacyTarget: kept screens", () => {
  test("/more/settings opens Settings without a request", () => {
    expect(legacyTarget("/more/settings", {})).toEqual({
      href: "/settings",
      say: null,
    });
  });

  test("/more/authenticator opens the Authenticator without a request", () => {
    expect(legacyTarget("/more/authenticator", {})).toEqual({
      href: "/authenticator",
      say: null,
    });
  });

  test("/more/ai-connections opens AI connections without a request", () => {
    expect(legacyTarget("/more/ai-connections", {})).toEqual({
      href: "/ai-connections",
      say: null,
    });
  });
});

describe("legacyTarget: plain home", () => {
  const plainHome: LegacyTarget = { href: "/", say: null };

  test("/jarvis opens home without a request", () => {
    expect(legacyTarget("/jarvis", {})).toEqual(plainHome);
  });

  test("/chat/<x> opens home without a request", () => {
    expect(legacyTarget("/chat/conv-1", {})).toEqual(plainHome);
  });

  test("an unknown path opens home without a request", () => {
    expect(legacyTarget("/definitely/not/a/screen", {})).toEqual(plainHome);
  });

  test("the root path opens home without a request", () => {
    expect(legacyTarget("/", {})).toEqual(plainHome);
  });
});
