import { describe, expect, test } from "bun:test";
import { type KeyRow, keyState, limitUse } from "./key-model";

const NOW = 1_800_000_000_000;
const KEY: KeyRow = {
  id: "0199c0de-1234-7abc-8def-0123456789ab",
  name: "laptop",
  prefix: "llms_abc",
  enabled: true,
  revokedAt: null,
  expiresAt: null,
  models: [],
  capture: "full",
  priority: 0,
  tags: [],
  notes: "",
  lastUsedAt: null,
  createdAt: NOW,
  requestsPerMinute: 11,
  tokensPerMinute: 12,
  requestsPerDay: 13,
  tokensPerDay: 14,
  tokensPerMonth: 15,
  maxConcurrent: 16,
  maxInputTokens: 17,
  maxOutputTokens: 18,
  usage: {
    minute: { requests: 1, tokens: 2 },
    day: { requests: 3, tokens: 4 },
    month: { requests: 5, tokens: 6 },
    live: 7,
  },
};

describe("a key's state", () => {
  test("is active until something ends it", () => {
    expect(keyState(KEY, NOW)).toBe("active");
    expect(keyState({ ...KEY, expiresAt: NOW + 1000 }, NOW)).toBe("active");
  });

  test("names what ended it", () => {
    expect(keyState({ ...KEY, enabled: false }, NOW)).toBe("disabled");
    expect(keyState({ ...KEY, expiresAt: NOW - 1000 }, NOW)).toBe("expired");
    expect(keyState({ ...KEY, revokedAt: NOW - 1000 }, NOW)).toBe("revoked");
  });
});

test("each limit is held against its own usage, without the per-request ones", () => {
  const use = Object.fromEntries(
    limitUse(KEY).map(({ key, used, limit }) => [key, [used, limit]]),
  );
  expect(use).toEqual({
    requestsPerMinute: [1, 11],
    tokensPerMinute: [2, 12],
    requestsPerDay: [3, 13],
    tokensPerDay: [4, 14],
    tokensPerMonth: [6, 15],
    maxConcurrent: [7, 16],
  });
});
