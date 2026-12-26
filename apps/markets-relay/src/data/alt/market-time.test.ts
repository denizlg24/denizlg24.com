import { describe, expect, test } from "bun:test";
import {
  coversLastClose,
  currentSession,
  europeClock,
  inSession,
  lastClosedSession,
  newYorkDate,
  type SessionClock,
} from "./market-time";

/** Week of Monday 13 July 2026 (daylight time) and of Monday 12 January 2026. */
const SUMMER = {
  thursday: "2026-07-16",
  friday: "2026-07-17",
  saturday: "2026-07-18",
  sunday: "2026-07-19",
  monday: "2026-07-20",
  tuesday: "2026-07-21",
};
const WINTER = {
  thursday: "2026-01-15",
  friday: "2026-01-16",
  saturday: "2026-01-17",
  sunday: "2026-01-18",
  monday: "2026-01-19",
  tuesday: "2026-01-20",
};

const newYork: SessionClock = {
  date: newYorkDate,
  inSession,
  currentSession,
  lastClosedSession,
  coversLastClose,
};

const markets = [
  {
    market: "New York",
    clock: newYork,
    beforeOpen: "09:29:59.999",
    open: "09:30:00.000",
    beforeEnd: "16:14:59.999",
    end: "16:15:00.000",
    summerOffset: "-04:00",
    winterOffset: "-05:00",
  },
  {
    market: "Europe",
    clock: europeClock,
    beforeOpen: "07:59:59.999",
    open: "08:00:00.000",
    beforeEnd: "16:54:59.999",
    end: "16:55:00.000",
    summerOffset: "+01:00",
    winterOffset: "+00:00",
  },
];

const cases = markets.flatMap((market) => [
  { ...market, season: "summer", days: SUMMER, offset: market.summerOffset },
  { ...market, season: "winter", days: WINTER, offset: market.winterOffset },
]);

for (const c of cases) {
  const { clock, days, open, beforeOpen, beforeEnd, end } = c;
  const local = (day: string, time: string) =>
    new Date(`${day}T${time}${c.offset}`);
  const midday = "12:00:00.000";
  const evening = "20:00:00.000";
  const early = "06:00:00.000";

  describe(`${c.market} in ${c.season}`, () => {
    test("the date turns over at local midnight", () => {
      expect(clock.date(local(days.friday, "00:00:00.000"))).toBe(days.friday);
      expect(clock.date(local(days.friday, "23:59:59.999"))).toBe(days.friday);
      expect(clock.date(local(days.saturday, "00:00:00.000"))).toBe(
        days.saturday,
      );
    });

    test("the session starts at the opening minute, inclusive", () => {
      expect(clock.inSession(local(days.friday, beforeOpen))).toBe(false);
      expect(clock.inSession(local(days.friday, open))).toBe(true);
    });

    test("the session ends at the closing minute, exclusive", () => {
      expect(clock.inSession(local(days.friday, beforeEnd))).toBe(true);
      expect(clock.inSession(local(days.friday, end))).toBe(false);
    });

    test("every weekday has a session at midday, weekends have none", () => {
      const open = Object.entries(days)
        .filter(([, day]) => clock.inSession(local(day, midday)))
        .map(([name]) => name);
      expect(open).toEqual(["thursday", "friday", "monday", "tuesday"]);
    });

    test("the current session is yesterday's until today's opens", () => {
      expect(clock.currentSession(local(days.friday, beforeOpen))).toBe(
        days.thursday,
      );
      expect(clock.currentSession(local(days.friday, open))).toBe(days.friday);
    });

    test("the current session stays today's after the end", () => {
      expect(clock.currentSession(local(days.friday, end))).toBe(days.friday);
      expect(clock.currentSession(local(days.friday, evening))).toBe(
        days.friday,
      );
    });

    test("the current session is Friday's all weekend and until Monday opens", () => {
      for (const at of [
        local(days.saturday, early),
        local(days.saturday, midday),
        local(days.sunday, midday),
        local(days.sunday, evening),
        local(days.monday, beforeOpen),
      ])
        expect(clock.currentSession(at)).toBe(days.friday);
      expect(clock.currentSession(local(days.monday, open))).toBe(days.monday);
    });

    test("the last closed session becomes today's at the end of the session", () => {
      expect(clock.lastClosedSession(local(days.friday, early))).toBe(
        days.thursday,
      );
      expect(clock.lastClosedSession(local(days.friday, beforeEnd))).toBe(
        days.thursday,
      );
      expect(clock.lastClosedSession(local(days.friday, end))).toBe(
        days.friday,
      );
    });

    test("the last closed session is Friday's until Monday's ends", () => {
      for (const at of [
        local(days.saturday, midday),
        local(days.sunday, evening),
        local(days.monday, early),
        local(days.monday, midday),
        local(days.monday, beforeEnd),
      ])
        expect(clock.lastClosedSession(at)).toBe(days.friday);
      expect(clock.lastClosedSession(local(days.monday, end))).toBe(
        days.monday,
      );
    });

    const covers = (
      fetched: [day: string, time: string],
      at: [day: string, time: string],
    ) => clock.coversLastClose(local(...fetched).getTime(), local(...at));

    test("a fetch after the close covers it until the next session ends", () => {
      const fetched: [string, string] = [days.thursday, evening];
      expect(covers(fetched, [days.thursday, "21:00:00.000"])).toBe(true);
      expect(covers(fetched, [days.friday, early])).toBe(true);
      expect(covers(fetched, [days.friday, midday])).toBe(true);
      expect(covers(fetched, [days.friday, beforeEnd])).toBe(true);
      expect(covers(fetched, [days.friday, end])).toBe(false);
    });

    test("a fetch at the very end of the session covers it, just before does not", () => {
      const at: [string, string] = [days.friday, evening];
      expect(covers([days.friday, end], at)).toBe(true);
      expect(covers([days.friday, beforeEnd], at)).toBe(false);
    });

    test("a fetch before the open does not cover that day's close", () => {
      expect(covers([days.friday, early], [days.friday, evening])).toBe(false);
    });

    test("a fetch before the open covers the previous close while today is open", () => {
      expect(covers([days.friday, early], [days.friday, midday])).toBe(true);
    });

    test("a fetch during a session never counts, even with that session still open", () => {
      expect(covers([days.friday, open], [days.friday, midday])).toBe(false);
      expect(covers([days.friday, midday], [days.saturday, midday])).toBe(
        false,
      );
    });

    test("a fetch on Friday evening or at the weekend covers Monday morning", () => {
      const at: [string, string] = [days.monday, early];
      expect(covers([days.friday, evening], at)).toBe(true);
      expect(covers([days.saturday, midday], at)).toBe(true);
      expect(covers([days.sunday, midday], at)).toBe(true);
      expect(covers([days.thursday, evening], at)).toBe(false);
    });

    test("a weekend fetch is outdated once Monday's session ends", () => {
      expect(covers([days.sunday, midday], [days.monday, midday])).toBe(true);
      expect(covers([days.sunday, midday], [days.monday, end])).toBe(false);
    });
  });
}

describe("clock changes", () => {
  test("New York's open moves an hour in UTC over the 8 March 2026 change", () => {
    expect(inSession(new Date("2026-03-06T14:29:00Z"))).toBe(false);
    expect(inSession(new Date("2026-03-06T14:30:00Z"))).toBe(true);
    expect(inSession(new Date("2026-03-09T13:29:00Z"))).toBe(false);
    expect(inSession(new Date("2026-03-09T13:30:00Z"))).toBe(true);
  });

  test("Europe's open follows London over the 29 March 2026 change", () => {
    expect(europeClock.inSession(new Date("2026-03-27T07:59:00Z"))).toBe(false);
    expect(europeClock.inSession(new Date("2026-03-27T08:00:00Z"))).toBe(true);
    expect(europeClock.inSession(new Date("2026-03-30T06:59:00Z"))).toBe(false);
    expect(europeClock.inSession(new Date("2026-03-30T07:00:00Z"))).toBe(true);
  });

  test("Friday stays the last close across the change", () => {
    expect(lastClosedSession(new Date("2026-03-09T13:00:00Z"))).toBe(
      "2026-03-06",
    );
    expect(
      europeClock.lastClosedSession(new Date("2026-03-30T06:30:00Z")),
    ).toBe("2026-03-27");
  });
});

test("the two clocks disagree on one instant", () => {
  const morningInLondon = new Date("2026-07-20T10:00:00Z");
  expect(europeClock.inSession(morningInLondon)).toBe(true);
  expect(inSession(morningInLondon)).toBe(false);
  expect(europeClock.currentSession(morningInLondon)).toBe("2026-07-20");
  expect(currentSession(morningInLondon)).toBe("2026-07-17");

  const nightInLondon = new Date("2026-07-20T23:30:00Z");
  expect(europeClock.date(nightInLondon)).toBe("2026-07-21");
  expect(newYorkDate(nightInLondon)).toBe("2026-07-20");
});

test("the previous weekday crosses a year boundary", () => {
  // 1 January 2026 is a Thursday; holidays are not modelled.
  expect(currentSession(new Date("2026-01-01T09:00:00-05:00"))).toBe(
    "2025-12-31",
  );
  expect(europeClock.currentSession(new Date("2026-01-01T07:00:00Z"))).toBe(
    "2025-12-31",
  );
});
