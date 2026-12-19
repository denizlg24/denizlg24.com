import { describe, expect, test } from "bun:test";
import {
  batteryContext,
  nowPlayingText,
  weatherSummary,
} from "./device-context-format";

describe("batteryContext", () => {
  test("reads the percent as a 0–1 level", () => {
    const battery = batteryContext({ battery: 42, batteryState: "unplugged" });
    expect(battery?.level).toBeCloseTo(0.42, 10);
    expect(battery?.charging).toBe(false);
  });

  test("an empty battery is level 0", () => {
    expect(batteryContext({ battery: 0, batteryState: "unplugged" })).toEqual({
      level: 0,
      charging: false,
    });
  });

  test("a full battery is level 1", () => {
    expect(batteryContext({ battery: 100, batteryState: "full" })).toEqual({
      level: 1,
      charging: true,
    });
  });

  test("charging counts as charging", () => {
    expect(
      batteryContext({ battery: 80, batteryState: "charging" })?.charging,
    ).toBe(true);
  });

  test("full counts as charging", () => {
    expect(
      batteryContext({ battery: 99, batteryState: "full" })?.charging,
    ).toBe(true);
  });

  test.each(["unplugged", "unknown", "", "Charging"])(
    "the state %p is not charging",
    (batteryState) => {
      expect(batteryContext({ battery: 50, batteryState })?.charging).toBe(
        false,
      );
    },
  );

  test("a missing state is not charging", () => {
    expect(batteryContext({ battery: 50 })?.charging).toBe(false);
  });

  test("is undefined without a percent", () => {
    expect(batteryContext({ batteryState: "charging" })).toBeUndefined();
    expect(batteryContext({})).toBeUndefined();
  });

  test.each<unknown>(["50", null, true, { value: 50 }])(
    "is undefined for the non-numeric percent %p",
    (battery) => {
      expect(
        batteryContext({ battery, batteryState: "charging" }),
      ).toBeUndefined();
    },
  );

  test.each([-1, -0.5, 100.5, 101, 1000])(
    "is undefined for the out-of-range percent %p",
    (battery) => {
      expect(
        batteryContext({ battery, batteryState: "charging" }),
      ).toBeUndefined();
    },
  );
});

describe("nowPlayingText", () => {
  test("joins title and subtitle with an em dash", () => {
    expect(
      nowPlayingText({
        status: "playing",
        title: "So What",
        subtitle: "Miles Davis",
      }),
    ).toBe("So What — Miles Davis");
  });

  test("is just the title without a subtitle", () => {
    expect(nowPlayingText({ status: "playing", title: "So What" })).toBe(
      "So What",
    );
  });

  test("is just the title when the subtitle is empty", () => {
    expect(
      nowPlayingText({ status: "playing", title: "So What", subtitle: "" }),
    ).toBe("So What");
  });

  test("is undefined while paused", () => {
    expect(
      nowPlayingText({
        status: "paused",
        title: "So What",
        subtitle: "Miles Davis",
      }),
    ).toBeUndefined();
  });

  test("is undefined while stopped", () => {
    expect(
      nowPlayingText({ status: "stopped", title: "So What" }),
    ).toBeUndefined();
  });

  test("is undefined without a title", () => {
    expect(
      nowPlayingText({ status: "playing", subtitle: "Miles Davis" }),
    ).toBeUndefined();
  });

  test("is undefined with an empty title", () => {
    expect(
      nowPlayingText({ status: "playing", title: "", subtitle: "Miles Davis" }),
    ).toBeUndefined();
  });

  test("is undefined without a status", () => {
    expect(nowPlayingText({ title: "So What" })).toBeUndefined();
  });

  test.each<[unknown]>([
    [null],
    [undefined],
    ["playing"],
    ["So What"],
    [3],
    [[]],
  ])("is undefined for %p", (music) => {
    expect(nowPlayingText(music)).toBeUndefined();
  });
});

describe("weatherSummary", () => {
  const today = {
    high: 17,
    low: 8,
    condition: "Rain",
    precipitationChance: 0.6,
  };
  const tomorrow = {
    high: 23,
    low: 11,
    condition: "Sunny",
    precipitationChance: 0,
  };
  const full = {
    place: "Porto",
    units: "celsius",
    current: { temperature: 14, feelsLike: 12, condition: "Cloudy", wind: 18 },
    daily: [today, tomorrow],
  };

  const expectClean = (line: string | undefined) => {
    expect(line).toBeDefined();
    expect(line).not.toContain("\n");
    expect(line).not.toContain("undefined");
    expect(line).not.toContain("NaN");
    expect(line).not.toContain("null");
  };

  test("mentions place, current condition and temperature, and today's range", () => {
    const line = weatherSummary(full);
    expectClean(line);
    expect(line).toContain("Porto");
    expect(line).toContain("Cloudy");
    expect(line).toMatch(/(^|[^\d])14([^\d]|$)/);
    expect(line).toMatch(/(^|[^\d])8([^\d]|$)/);
    expect(line).toMatch(/(^|[^\d])17([^\d]|$)/);
  });

  test("mentions the rain chance when there is one", () => {
    const withRain = weatherSummary(full);
    const withoutRain = weatherSummary({
      ...full,
      daily: [
        { high: today.high, low: today.low, condition: today.condition },
        tomorrow,
      ],
    });
    expectClean(withRain);
    expectClean(withoutRain);
    expect(withRain).not.toBe(withoutRain);
    expect((withRain ?? "").length).toBeGreaterThan((withoutRain ?? "").length);
  });

  test("keeps a negative temperature's sign", () => {
    const line = weatherSummary({
      place: "Bragança",
      current: { temperature: -3, condition: "Clear" },
      daily: [{ high: 4, low: -6 }],
    });
    expectClean(line);
    expect(line).toContain("-3");
    expect(line).toContain("-6");
  });

  test("leaves out today's range when there is no daily forecast", () => {
    const line = weatherSummary({ place: full.place, current: full.current });
    expectClean(line);
    expect(line).toContain("Porto");
    expect(line).toContain("Cloudy");
    expect(line).toMatch(/(^|[^\d])14([^\d]|$)/);
  });

  test("leaves out today's range when the daily forecast is empty", () => {
    const line = weatherSummary({ ...full, daily: [] });
    expectClean(line);
    expect(line).toContain("Cloudy");
  });

  test("leaves out the current conditions when there are none", () => {
    const line = weatherSummary({ place: full.place, daily: full.daily });
    expectClean(line);
    expect(line).toContain("Porto");
    expect(line).toMatch(/(^|[^\d])8([^\d]|$)/);
    expect(line).toMatch(/(^|[^\d])17([^\d]|$)/);
  });

  test("leaves out the place when there is none", () => {
    const line = weatherSummary({ current: full.current, daily: full.daily });
    expectClean(line);
    expect(line).toContain("Cloudy");
  });

  test("leaves out the condition when there is none", () => {
    const line = weatherSummary({
      place: "Porto",
      current: { temperature: 14 },
    });
    expectClean(line);
    expect(line).toMatch(/(^|[^\d])14([^\d]|$)/);
  });

  test.each<unknown>([null, undefined, "sunny", 42, true])(
    "is undefined for %p",
    (forecast) => {
      expect(weatherSummary(forecast)).toBeUndefined();
    },
  );

  test("is undefined for an empty forecast", () => {
    expect(weatherSummary({})).toBeUndefined();
  });

  test("is undefined when the current temperature is not a number", () => {
    expect(
      weatherSummary({ current: { temperature: "warm", condition: "Sunny" } }),
    ).toBeUndefined();
  });
});
