import { describe, expect, test } from "bun:test";
import {
  DEFAULT_SETTINGS,
  datasetInputSchema,
  type EvalRunInput,
  evalRunInputSchema,
  type KeyLimits,
  keyLimitsSchema,
  type ModelInput,
  modelInputSchema,
  type Scorer,
  scoreInputSchema,
  settingsSchema,
} from "./contract";

const unlimited: KeyLimits = {
  requestsPerMinute: null,
  tokensPerMinute: null,
  requestsPerDay: null,
  tokensPerDay: null,
  tokensPerMonth: null,
  maxConcurrent: null,
  maxInputTokens: null,
  maxOutputTokens: null,
};
const LIMITS = [
  "requestsPerMinute",
  "tokensPerMinute",
  "requestsPerDay",
  "tokensPerDay",
  "tokensPerMonth",
  "maxConcurrent",
  "maxInputTokens",
  "maxOutputTokens",
] as const satisfies (keyof KeyLimits)[];

describe("key limits", () => {
  test("may all be null", () => {
    expect(keyLimitsSchema.parse(unlimited)).toEqual(unlimited);
  });

  test.each(LIMITS)("%s takes positive integers only", (name) => {
    const accepts = (value: number) =>
      keyLimitsSchema.safeParse({ ...unlimited, [name]: value }).success;
    expect(accepts(1)).toBe(true);
    expect(accepts(5_000_000)).toBe(true);
    expect(accepts(0)).toBe(false);
    expect(accepts(-1)).toBe(false);
    expect(accepts(1.5)).toBe(false);
    expect(accepts(Number.NaN)).toBe(false);
    expect(accepts(Number.POSITIVE_INFINITY)).toBe(false);
  });
});

describe("slugs", () => {
  const accepts = (name: string) =>
    datasetInputSchema.safeParse({ name, description: "" }).success;

  test.each(["a", "7", "qwen4-35b", "a.b_c-d", "0.5b", "a".repeat(64)])(
    "accept %s",
    (name) => {
      expect(accepts(name)).toBe(true);
    },
  );

  test.each([
    "",
    "a".repeat(65),
    "Qwen",
    ".a",
    "_a",
    "-a",
    "a b",
    "a/b",
    "a:b",
    "é",
    "a\nb",
  ])("refuse %j", (name) => {
    expect(accepts(name)).toBe(false);
  });
});

describe("scores", () => {
  const accepts = (value: number) =>
    scoreInputSchema.safeParse({ name: "quality", value }).success;

  test("reach from minus to plus a million", () => {
    for (const value of [0, -0.25, 1_000_000, -1_000_000]) {
      expect(accepts(value)).toBe(true);
    }
    expect(accepts(1_000_000.5)).toBe(false);
    expect(accepts(-1_000_000.5)).toBe(false);
  });

  test("must be finite numbers", () => {
    expect(accepts(Number.NaN)).toBe(false);
    expect(accepts(Number.POSITIVE_INFINITY)).toBe(false);
    expect(accepts(Number.NEGATIVE_INFINITY)).toBe(false);
    expect(
      scoreInputSchema.safeParse({ name: "quality", value: "1" }).success,
    ).toBe(false);
  });

  test("have no comment unless one is given", () => {
    expect(scoreInputSchema.parse({ name: "quality", value: 1 })).toEqual({
      name: "quality",
      value: 1,
      comment: null,
    });
  });
});

describe("eval runs", () => {
  const scorer: Scorer = { kind: "json_valid" };
  const run = (scorers: Scorer[]): EvalRunInput => ({
    name: "Nightly",
    datasetId: "3f1c1c0e-6f0a-4a44-9f4d-0b5f8f0f7a11",
    modelId: "qwen",
    promptId: null,
    promptVersion: null,
    params: {},
    scorers,
  });
  const accepts = (count: number) =>
    evalRunInputSchema.safeParse(
      run(Array.from({ length: count }, () => scorer)),
    ).success;

  test("need between 1 and 10 scorers", () => {
    expect(accepts(0)).toBe(false);
    expect(accepts(1)).toBe(true);
    expect(accepts(10)).toBe(true);
    expect(accepts(11)).toBe(false);
  });
});

describe("models", () => {
  const model: ModelInput = {
    id: "qwen",
    description: "",
    aliases: [],
    enabled: true,
    upstreamUrl: "http://llm:8080",
    upstreamModel: "Qwen4-35B",
    upstreamKeyEnv: null,
    contextWindow: 98_304,
    maxOutputTokens: null,
    concurrency: 1,
    maxQueue: 20,
    queueTimeoutMs: 600_000,
    inputPrice: 0,
    cachedInputPrice: 0,
    outputPrice: 0,
    defaultParams: {},
  };
  const accepts = (change: Partial<ModelInput>) =>
    modelInputSchema.safeParse({ ...model, ...change }).success;

  test.each(["LLM_API_KEY", "OPENAI_API_KEY", "A1_B2_API_KEY"])(
    "take %s as the upstream key's variable",
    (upstreamKeyEnv) => {
      expect(accepts({ upstreamKeyEnv })).toBe(true);
    },
  );

  test("need no upstream key", () => {
    expect(accepts({ upstreamKeyEnv: null })).toBe(true);
  });

  test.each([
    "",
    "llm_api_key",
    "LLM_KEY",
    "DATABASE_URL",
    "LLMS_INTERNAL_TOKEN",
    "LLM_API_KEY_OLD",
    "LLM-API_KEY",
    "LLM_API_KEY\nX",
  ])("refuse %j as the upstream key's variable", (upstreamKeyEnv) => {
    expect(accepts({ upstreamKeyEnv })).toBe(false);
  });

  test.each(["http://llm:8080", "https://api.example.com/v1"])(
    "take %s as upstream",
    (upstreamUrl) => {
      expect(accepts({ upstreamUrl })).toBe(true);
    },
  );

  test.each([
    "",
    "llm:8080",
    "ftp://llm/",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "not a url",
  ])("refuse %j as upstream", (upstreamUrl) => {
    expect(accepts({ upstreamUrl })).toBe(false);
  });
});

test("the default settings are valid settings", () => {
  expect(settingsSchema.parse(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
});
