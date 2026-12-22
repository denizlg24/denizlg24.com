import { describe, expect, test } from "bun:test";
import {
  betaConfigSchema,
  betaIntervalDays,
  betaIntervals,
  betaWindowPresets,
  defaultBetaConfig,
  MIN_BETA_OBSERVATIONS,
  sameBetaConfig,
} from "./beta-config";

describe("beta study configuration", () => {
  test("the default configuration is valid and survives parsing unchanged", () => {
    expect(betaConfigSchema.parse(defaultBetaConfig)).toEqual(
      defaultBetaConfig,
    );
  });

  test("a stored configuration round-trips through JSON", () => {
    const stored: unknown = JSON.parse(JSON.stringify(defaultBetaConfig));
    expect(betaConfigSchema.parse(stored)).toEqual(defaultBetaConfig);
  });

  test("windows below 12 returns are rejected", () => {
    for (const window of [11, 1, 0, -12]) {
      expect(
        betaConfigSchema.safeParse({ ...defaultBetaConfig, windows: [window] })
          .success,
      ).toBe(false);
    }
  });

  test("one short window among good ones is still rejected", () => {
    expect(
      betaConfigSchema.safeParse({ ...defaultBetaConfig, windows: [60, 11] })
        .success,
    ).toBe(false);
  });

  test("a window of exactly 12 returns is accepted", () => {
    expect(MIN_BETA_OBSERVATIONS).toBe(12);
    expect(
      betaConfigSchema.safeParse({ ...defaultBetaConfig, windows: [12] })
        .success,
    ).toBe(true);
  });

  test("an unknown interval is rejected", () => {
    expect(
      betaConfigSchema.safeParse({ ...defaultBetaConfig, interval: "7d" })
        .success,
    ).toBe(false);
  });

  test("each interval spans its number of trading days", () => {
    expect(betaIntervalDays).toEqual({
      "1d": 1,
      "1wk": 5,
      "15d": 15,
      "30d": 30,
      "60d": 60,
    });
  });

  test("every offered window is one the configuration accepts", () => {
    for (const interval of betaIntervals) {
      expect(betaWindowPresets[interval].length).toBeGreaterThan(0);
      for (const window of betaWindowPresets[interval])
        expect(
          betaConfigSchema.safeParse({
            ...defaultBetaConfig,
            interval,
            windows: [window],
          }).success,
        ).toBe(true);
    }
  });

  test("configurations are the same by value and differ when any field does", () => {
    const base = { ...defaultBetaConfig, windows: [60], years: 2 };
    expect(sameBetaConfig(base, { ...base, windows: [60] })).toBe(true);
    expect(sameBetaConfig(base, { ...base, windows: [61] })).toBe(false);
    expect(sameBetaConfig(base, { ...base, years: 3 })).toBe(false);
    expect(sameBetaConfig(base, { ...base, band: !base.band })).toBe(false);
    expect(sameBetaConfig(base, { ...base, adjusted: !base.adjusted })).toBe(
      false,
    );
    expect(sameBetaConfig(base, { ...base, benchmarks: ["^FTSE"] })).toBe(
      false,
    );
  });
});
