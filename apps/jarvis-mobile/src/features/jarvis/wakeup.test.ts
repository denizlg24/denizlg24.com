import { describe, expect, test } from "bun:test";
import {
  backupAlarmAt,
  type Wakeup,
  wakeBriefDue,
  wakeInstant,
} from "./wake-time";

process.env.TZ = "Europe/Lisbon";

const MINUTE = 60_000;
const at = (
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second = 0,
  ms = 0,
) => new Date(year, month - 1, day, hour, minute, second, ms);

describe("wakeInstant without a date", () => {
  test("is later today when the time is still ahead", () => {
    const now = at(2026, 12, 6, 6, 0);
    expect(wakeInstant("07:30", undefined, now)?.getTime()).toBe(
      at(2026, 12, 6, 7, 30).getTime(),
    );
  });

  test("is tomorrow when the time has passed today", () => {
    const now = at(2026, 12, 6, 8, 0);
    expect(wakeInstant("07:30", undefined, now)?.getTime()).toBe(
      at(2026, 12, 7, 7, 30).getTime(),
    );
  });

  test("treats a time exactly equal to now as passed", () => {
    const now = at(2026, 12, 6, 7, 30);
    expect(wakeInstant("07:30", undefined, now)?.getTime()).toBe(
      at(2026, 12, 7, 7, 30).getTime(),
    );
  });

  test("is today when now is a millisecond before the time", () => {
    const now = at(2026, 12, 6, 7, 29, 59, 999);
    expect(wakeInstant("07:30", undefined, now)?.getTime()).toBe(
      at(2026, 12, 6, 7, 30).getTime(),
    );
  });

  test("is tomorrow when now is inside the same minute, past its start", () => {
    const now = at(2026, 12, 6, 7, 30, 30);
    expect(wakeInstant("07:30", undefined, now)?.getTime()).toBe(
      at(2026, 12, 7, 7, 30).getTime(),
    );
  });

  test("lands on the start of the minute", () => {
    const now = at(2026, 12, 6, 6, 15, 42, 123);
    const wake = wakeInstant("07:30", undefined, now);
    expect(wake?.getSeconds()).toBe(0);
    expect(wake?.getMilliseconds()).toBe(0);
  });

  test("midnight just before midnight is the next day", () => {
    const now = at(2026, 12, 6, 23, 59);
    expect(wakeInstant("00:00", undefined, now)?.getTime()).toBe(
      at(2026, 12, 7, 0, 0).getTime(),
    );
  });

  test("rolls over the end of the year", () => {
    const now = at(2026, 12, 31, 23, 0);
    expect(wakeInstant("06:45", undefined, now)?.getTime()).toBe(
      at(2027, 1, 1, 6, 45).getTime(),
    );
  });

  test("23:59 is still today a minute before it", () => {
    const now = at(2026, 12, 6, 23, 58);
    expect(wakeInstant("23:59", undefined, now)?.getTime()).toBe(
      at(2026, 12, 6, 23, 59).getTime(),
    );
  });

  test("keeps the local clock time across a spring-forward night", () => {
    // Europe/Lisbon moves 01:00 -> 02:00 on 2027-03-28: the next 07:00 is 23 h away.
    const now = at(2027, 3, 27, 8, 0);
    const wake = wakeInstant("07:00", undefined, now);
    expect(wake?.getTime()).toBe(at(2027, 3, 28, 7, 0).getTime());
    expect(wake?.getHours()).toBe(7);
    expect(wake?.getDate()).toBe(28);
  });

  test("keeps the local clock time across a fall-back night", () => {
    // Europe/Lisbon moves 02:00 -> 01:00 on 2026-10-25: the next 07:00 is 25 h away.
    const now = at(2026, 10, 24, 8, 0);
    const wake = wakeInstant("07:00", undefined, now);
    expect(wake?.getHours()).toBe(7);
    expect(wake?.getMinutes()).toBe(0);
    expect(wake?.getDate()).toBe(25);
  });
});

describe("wakeInstant with a date", () => {
  const now = at(2026, 12, 6, 9, 0);

  test("is that local day at that time", () => {
    expect(wakeInstant("07:00", "2026-12-10", now)?.getTime()).toBe(
      at(2026, 12, 10, 7, 0).getTime(),
    );
  });

  test("is today at a time still ahead", () => {
    expect(wakeInstant("09:01", "2026-12-06", now)?.getTime()).toBe(
      at(2026, 12, 6, 9, 1).getTime(),
    );
  });

  test("is null when that instant equals now", () => {
    expect(wakeInstant("09:00", "2026-12-06", now)).toBeNull();
  });

  test("is null for an earlier time today", () => {
    expect(wakeInstant("07:00", "2026-12-06", now)).toBeNull();
  });

  test("is null for a past day", () => {
    expect(wakeInstant("10:00", "2026-12-05", now)).toBeNull();
  });

  test("does not roll a passed dated time to the next day", () => {
    expect(wakeInstant("08:59", "2026-12-06", now)).toBeNull();
  });

  test("accepts a leap day", () => {
    expect(wakeInstant("07:00", "2028-02-29", now)?.getTime()).toBe(
      at(2028, 2, 29, 7, 0).getTime(),
    );
  });

  test.each([
    "2026-12-5",
    "2026/12/10",
    "10-12-2026",
    "tomorrow",
    "2026-12-10T07:00",
  ])("is null for the malformed date %p", (date) => {
    expect(wakeInstant("07:00", date, now)).toBeNull();
  });

  test.each([
    "2027-02-29",
    "2026-02-30",
    "2026-04-31",
    "2026-13-01",
    "2026-12-00",
  ])("is null for the impossible date %p", (date) => {
    expect(wakeInstant("07:00", date, now)).toBeNull();
  });
});

describe("wakeInstant with a malformed time", () => {
  const now = at(2026, 12, 6, 6, 0);

  test.each(["7:00", "24:00", "ab:cd", "12:60", "07:5", "07:00:00", ""])(
    "is null for %p without a date",
    (time) => {
      expect(wakeInstant(time, undefined, now)).toBeNull();
    },
  );

  test.each(["7:00", "24:00", "ab:cd"])(
    "is null for %p with a date",
    (time) => {
      expect(wakeInstant(time, "2026-12-10", now)).toBeNull();
    },
  );
});

describe("backupAlarmAt", () => {
  const fireAt = at(2026, 12, 7, 7, 0);
  const offset = (musicSeconds: number) =>
    backupAlarmAt(fireAt, musicSeconds).getTime() - fireAt.getTime();

  test("is three minutes after with no music", () => {
    expect(offset(0)).toBe(3 * MINUTE);
  });

  test("is three minutes after a one-minute song", () => {
    expect(offset(60)).toBe(3 * MINUTE);
  });

  test("is three minutes when the song plus two minutes is exactly three", () => {
    expect(offset(60)).toBe(180_000);
  });

  test("follows the song once it plus two minutes exceeds three minutes", () => {
    expect(offset(61)).toBe(181_000);
  });

  test("is four minutes after a two-minute song", () => {
    expect(offset(120)).toBe(4 * MINUTE);
  });

  test("is seven minutes after a five-minute song", () => {
    expect(offset(300)).toBe(7 * MINUTE);
  });

  test("leaves the fire time untouched", () => {
    const before = fireAt.getTime();
    backupAlarmAt(fireAt, 300);
    expect(fireAt.getTime()).toBe(before);
  });
});

describe("wakeBriefDue", () => {
  const fireAt = at(2026, 12, 7, 7, 0);
  // The phone fired two minutes late; the brief follows the fired time, not the planned one.
  const firedAt = at(2026, 12, 7, 7, 2);
  const musicSeconds = 90;
  const briefPoint = firedAt.getTime() + musicSeconds * 1000;

  const wake = (overrides: Partial<Wakeup> = {}): Wakeup => ({
    fireAt: fireAt.toISOString(),
    song: { query: "Here Comes the Sun" },
    musicSeconds,
    alarmId: "alarm-1",
    backupAt: backupAlarmAt(fireAt, musicSeconds).toISOString(),
    firedAt: firedAt.toISOString(),
    ...overrides,
  });

  test("is due exactly when the song has had its seconds", () => {
    expect(wakeBriefDue(wake(), new Date(briefPoint))).toBe(true);
  });

  test("is not due a millisecond before the song ends", () => {
    expect(wakeBriefDue(wake(), new Date(briefPoint - 1))).toBe(false);
  });

  test("is still due just under fifteen minutes later", () => {
    expect(wakeBriefDue(wake(), new Date(briefPoint + 15 * MINUTE - 1))).toBe(
      true,
    );
  });

  test("is stale fifteen minutes later", () => {
    expect(wakeBriefDue(wake(), new Date(briefPoint + 15 * MINUTE))).toBe(
      false,
    );
  });

  test("is stale an hour later", () => {
    expect(wakeBriefDue(wake(), new Date(briefPoint + 60 * MINUTE))).toBe(
      false,
    );
  });

  test("measures from the fired time rather than the planned fire time", () => {
    const fromPlanned = fireAt.getTime() + musicSeconds * 1000;
    expect(wakeBriefDue(wake(), new Date(fromPlanned))).toBe(false);
    expect(
      wakeBriefDue(wake(), new Date(firedAt.getTime() + 16 * MINUTE)),
    ).toBe(true);
  });

  test("is due at the fired time when there is no music", () => {
    const now = new Date(firedAt.getTime());
    expect(wakeBriefDue(wake({ musicSeconds: 0 }), now)).toBe(true);
  });

  test("is not due before the wake has fired", () => {
    expect(
      wakeBriefDue(wake({ firedAt: undefined }), new Date(briefPoint)),
    ).toBe(false);
    expect(wakeBriefDue(wake({ firedAt: null }), new Date(briefPoint))).toBe(
      false,
    );
  });

  test.each(["", "not a date", "2026-13-45T99:99:99Z"])(
    "is not due when the fired timestamp is %p",
    (bad) => {
      expect(wakeBriefDue(wake({ firedAt: bad }), new Date(briefPoint))).toBe(
        false,
      );
    },
  );

  test("reads a fired timestamp written with an offset", () => {
    // 08:02+01:00 is 07:02Z; Lisbon is on UTC+0 in December, so 07:02 local.
    const fired = "2026-12-07T08:02:00+01:00";
    const point = Date.parse("2026-12-07T07:02:00Z") + musicSeconds * 1000;
    expect(wakeBriefDue(wake({ firedAt: fired }), new Date(point))).toBe(true);
    expect(wakeBriefDue(wake({ firedAt: fired }), new Date(point - 1))).toBe(
      false,
    );
  });
});
