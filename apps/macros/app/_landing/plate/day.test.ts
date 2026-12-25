import { describe, expect, test } from "bun:test";
import { demoTargets } from "@/app/_landing/demo-data";
import {
  type Dish,
  dishes,
  hourAngle,
  hourAt,
  hourOf,
  openingHour,
  plateAt,
} from "@/app/_landing/plate/day";

const OPENING = 12 + 41 / 60;
const CALORIE_TARGET = 2300;
const DISH_TIMES = ["07:45", "07:55", "12:40", "16:00", "19:30"];
const MACROS = ["protein", "carbs", "fat"] as const;

const minutesOfDay = Array.from({ length: 24 * 60 }, (_, minute) => minute);
const progressSteps = Array.from({ length: 1001 }, (_, step) => step / 1000);

function clockOf(minute: number) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;
}

function total(
  eaten: readonly Dish[],
  key: "calories" | "protein" | "carbs" | "fat",
) {
  return eaten
    .flatMap((dish) => dish.entries)
    .reduce((sum, entry) => sum + entry[key], 0);
}

describe("hourOf", () => {
  test.each([
    ["00:00", 0],
    ["00:30", 0.5],
    ["07:45", 7.75],
    ["12:00", 12],
    ["19:30", 19.5],
    ["23:59", 23 + 59 / 60],
  ])("reads %s as decimal hours", (time, hour) => {
    expect(hourOf(time)).toBeCloseTo(hour, 10);
  });
});

describe("openingHour", () => {
  test("is 12:41", () => {
    expect(openingHour).toBeCloseTo(OPENING, 10);
  });
});

describe("hourAt", () => {
  test("starts at the opening hour", () => {
    expect(hourAt(0)).toBeCloseTo(OPENING, 10);
  });

  test("ends a full day after the opening hour", () => {
    expect(hourAt(1)).toBeCloseTo(OPENING + 24, 10);
  });

  test("clamps progress outside 0..1", () => {
    expect(hourAt(-0.5)).toBe(hourAt(0));
    expect(hourAt(-100)).toBe(hourAt(0));
    expect(hourAt(1.5)).toBe(hourAt(1));
    expect(hourAt(100)).toBe(hourAt(1));
  });

  test("never goes back in time", () => {
    const hours = progressSteps.map(hourAt);
    const reversals = hours.filter(
      (hour, index) => index > 0 && hour < (hours[index - 1] ?? hour),
    );
    expect(reversals).toEqual([]);
  });

  test("holds still just after the start and just before the end", () => {
    expect(hourAt(0.001)).toBeCloseTo(OPENING, 10);
    expect(hourAt(0.999)).toBeCloseTo(OPENING + 24, 10);
  });

  test("is under way halfway through", () => {
    expect(hourAt(0.5)).toBeGreaterThan(OPENING);
    expect(hourAt(0.5)).toBeLessThan(OPENING + 24);
  });
});

describe("hourAngle", () => {
  test.each([
    [6, -90],
    [12, 0],
    [15, 45],
    [18, 90],
    [24, 180],
    [30, 270],
    [36, 360],
  ])("puts hour %d at %d degrees", (hour, angle) => {
    expect(hourAngle(hour)).toBeCloseTo(angle, 10);
  });

  test("turns exactly once over the whole scroll", () => {
    expect(hourAngle(hourAt(1)) - hourAngle(hourAt(0))).toBeCloseTo(360, 8);
  });
});

describe("dishes", () => {
  test("lists the five dishes in time order", () => {
    expect(dishes.map((dish) => dish.time)).toEqual(DISH_TIMES);
  });

  test("gives each dish the decimal hour of its time", () => {
    for (const dish of dishes) {
      const [hours, minutes] = dish.time.split(":").map(Number);
      expect(dish.hour).toBeCloseTo((hours ?? NaN) + (minutes ?? NaN) / 60, 10);
    }
  });

  test("gives each dish its own id", () => {
    expect(new Set(dishes.map((dish) => dish.id)).size).toBe(5);
  });
});

describe("plateAt clock", () => {
  test("shows every minute of the day", () => {
    const wrong = minutesOfDay
      .map((minute) => [clockOf(minute), plateAt(minute / 60).clock])
      .filter(([expected, actual]) => expected !== actual);
    expect(wrong).toEqual([]);
  });

  test("shows the same minutes on the next day", () => {
    const wrong = minutesOfDay
      .map((minute) => [clockOf(minute), plateAt(24 + minute / 60).clock])
      .filter(([expected, actual]) => expected !== actual);
    expect(wrong).toEqual([]);
  });

  test("wraps to 00:00 at midnight", () => {
    expect(plateAt(24).clock).toBe("00:00");
  });

  test("stays a valid time in the last seconds before midnight and each hour", () => {
    for (const hour of [7, 12, 23, 24, 31, 35]) {
      for (const secondsLeft of [45, 30, 20, 1]) {
        expect(plateAt(hour + 1 - secondsLeft / 3600).clock).toMatch(
          /^([01]\d|2[0-3]):[0-5]\d$/,
        );
      }
    }
  });
});

describe("plateAt landed", () => {
  test("keeps a dish off the plate well before its time", () => {
    for (const dish of dishes) {
      expect(plateAt(dish.hour - 1).landed[dish.id]).toBe(0);
      expect(plateAt(dish.hour - 2).landed[dish.id]).toBe(0);
    }
  });

  test("starts from nothing half an hour before a dish's time", () => {
    for (const dish of dishes) {
      expect(plateAt(dish.hour - 0.5).landed[dish.id]).toBeCloseTo(0, 8);
    }
  });

  test("raises a dish through the half hour before its time", () => {
    for (const dish of dishes) {
      const [early, middle, late] = [25, 15, 5].map(
        (minutes) => plateAt(dish.hour - minutes / 60).landed[dish.id],
      );
      expect(early).toBeGreaterThan(0);
      expect(middle).toBeGreaterThan(early ?? NaN);
      expect(late).toBeGreaterThan(middle ?? NaN);
      expect(late).toBeLessThan(1);
    }
  });

  test("has a dish fully landed exactly at its time", () => {
    for (const dish of dishes) {
      expect(plateAt(hourOf(dish.time)).landed[dish.id]).toBe(1);
    }
  });

  test("keeps earlier dishes on the plate until the last one lands", () => {
    const { landed } = plateAt(hourOf("19:30"));
    expect(dishes.map((dish) => landed[dish.id])).toEqual([1, 1, 1, 1, 1]);
  });

  test("has only the first three dishes at the opening hour", () => {
    const { landed } = plateAt(openingHour);
    expect(dishes.map((dish) => landed[dish.id])).toEqual([1, 1, 1, 0, 0]);
  });

  test("never rises again between the last dish and midnight", () => {
    for (const dish of dishes) {
      let previous = 1;
      for (let minute = 19 * 60 + 30; minute <= 24 * 60; minute += 1) {
        const share = plateAt(minute / 60).landed[dish.id];
        expect(share).toBeLessThanOrEqual(previous);
        previous = share;
      }
    }
  });

  test("fades rather than vanishing at midnight", () => {
    const { landed } = plateAt(24 - 1 / 60);
    for (const dish of dishes) {
      expect(landed[dish.id]).toBeLessThan(0.25);
    }
  });

  test("has an empty plate at midnight", () => {
    const { landed } = plateAt(24);
    expect(dishes.map((dish) => landed[dish.id])).toEqual([0, 0, 0, 0, 0]);
  });

  test("lands the dishes again on the next day", () => {
    for (const dish of dishes) {
      expect(plateAt(dish.hour + 24 - 1).landed[dish.id]).toBe(0);
      expect(plateAt(dish.hour + 24).landed[dish.id]).toBeCloseTo(1, 8);
    }
  });

  test("stays within 0..1 over two days", () => {
    for (const minute of [
      ...minutesOfDay,
      ...minutesOfDay.map((m) => m + 1440),
    ]) {
      for (const share of Object.values(plateAt(minute / 60).landed)) {
        expect(share).toBeGreaterThanOrEqual(0);
        expect(share).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe("plateAt calories left", () => {
  test("is 1,160 at the opening hour", () => {
    expect(plateAt(openingHour).caloriesLeft).toBe(1160);
  });

  test("is the whole target with an empty plate", () => {
    expect(plateAt(6).caloriesLeft).toBe(CALORIE_TARGET);
    expect(plateAt(24).caloriesLeft).toBe(CALORIE_TARGET);
  });

  test("subtracts every dish that has landed", () => {
    const beforeSnack = hourOf("15:00");
    expect(plateAt(beforeSnack).caloriesLeft).toBe(
      Math.round(CALORIE_TARGET - total(dishes.slice(0, 3), "calories")),
    );
    expect(plateAt(hourOf("16:00")).caloriesLeft).toBe(
      Math.round(CALORIE_TARGET - total(dishes.slice(0, 4), "calories")),
    );
    expect(plateAt(hourOf("19:30")).caloriesLeft).toBe(
      Math.round(CALORIE_TARGET - total(dishes, "calories")),
    );
  });

  test("counts a landing dish in part", () => {
    const { caloriesLeft } = plateAt(hourOf("19:15"));
    expect(caloriesLeft).toBeLessThan(plateAt(hourOf("18:30")).caloriesLeft);
    expect(caloriesLeft).toBeGreaterThan(plateAt(hourOf("19:30")).caloriesLeft);
  });

  test("is a whole number at every minute", () => {
    const fractional = minutesOfDay
      .map((minute) => plateAt(minute / 60).caloriesLeft)
      .filter((calories) => !Number.isInteger(calories));
    expect(fractional).toEqual([]);
  });
});

describe("plateAt macro progress", () => {
  test("is zero with an empty plate", () => {
    expect(plateAt(24).progress).toEqual({ protein: 0, carbs: 0, fat: 0 });
  });

  test.each([
    ["12:41", 3],
    ["16:00", 4],
    ["19:30", 5],
  ])("is the eaten share of each target at %s", (time, landedCount) => {
    const { progress } = plateAt(hourOf(time));
    for (const macro of MACROS) {
      const share =
        total(dishes.slice(0, landedCount), macro) / demoTargets[macro];
      expect(progress[macro]).toBeCloseTo(Math.min(1, share), 8);
    }
  });

  test("stays within 0..1 at every minute", () => {
    for (const minute of minutesOfDay) {
      const { progress } = plateAt(minute / 60);
      for (const macro of MACROS) {
        expect(progress[macro]).toBeGreaterThanOrEqual(0);
        expect(progress[macro]).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe("a full scroll", () => {
  test("ends on the plate it opened with", () => {
    const start = plateAt(hourAt(0));
    const end = plateAt(hourAt(1));
    expect(start.clock).toBe("12:41");
    expect(end.clock).toBe("12:41");
    expect(end.caloriesLeft).toBe(1160);
    for (const dish of dishes) {
      expect(end.landed[dish.id]).toBeCloseTo(start.landed[dish.id], 8);
    }
    for (const macro of MACROS) {
      expect(end.progress[macro]).toBeCloseTo(start.progress[macro], 8);
    }
  });
});
