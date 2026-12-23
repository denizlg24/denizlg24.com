import { describe, expect, test } from "bun:test";
import { generateKey, hashKey, looksLikeKey } from "./keys";

const BODY = "Ab0_-".repeat(8).concat("xyz");

describe("generated keys", () => {
  test("are llms_ and 43 base64url characters", () => {
    for (let i = 0; i < 200; i += 1) {
      expect(generateKey().secret).toMatch(/^llms_[A-Za-z0-9_-]{43}$/);
    }
  });

  test("never repeat", () => {
    const keys = Array.from({ length: 500 }, () => generateKey());
    expect(new Set(keys.map((key) => key.secret)).size).toBe(500);
    expect(new Set(keys.map((key) => key.hash)).size).toBe(500);
  });

  test("carry the first 11 characters of the secret as prefix", () => {
    const { secret, prefix } = generateKey();
    expect(prefix).toHaveLength(11);
    expect(secret.startsWith(prefix)).toBe(true);
  });

  test("carry the hash of their own secret", () => {
    const { secret, hash } = generateKey();
    expect(hash).toBe(hashKey(secret));
  });
});

describe("key hashes", () => {
  test("are the same every time", () => {
    expect(hashKey(`llms_${BODY}`)).toBe(hashKey(`llms_${BODY}`));
  });

  test("differ when one character differs", () => {
    expect(hashKey(`llms_${BODY}`)).not.toBe(
      hashKey(`llms_${BODY.slice(0, -1)}w`),
    );
  });

  test("do not contain the secret or its random part", () => {
    const { secret, hash } = generateKey();
    expect(hash).not.toContain(secret);
    expect(hash).not.toContain(secret.slice("llms_".length));
  });
});

describe("recognising a key", () => {
  test("accepts generated keys and any 43 base64url characters", () => {
    expect(looksLikeKey(generateKey().secret)).toBe(true);
    expect(looksLikeKey(`llms_${BODY}`)).toBe(true);
  });

  test.each([
    ["nothing", ""],
    ["the prefix alone", "llms_"],
    ["42 characters", `llms_${BODY.slice(1)}`],
    ["44 characters", `llms_${BODY}a`],
    ["another prefix", `sk-__${BODY}`],
    ["no prefix", BODY],
    ["an upper-case prefix", `LLMS_${BODY}`],
    ["a plus sign", `llms_+${BODY.slice(1)}`],
    ["a slash", `llms_/${BODY.slice(1)}`],
    ["padding", `llms_${BODY.slice(1)}=`],
    ["a non-ASCII letter", `llms_é${BODY.slice(1)}`],
    ["a leading space", ` llms_${BODY}`],
    ["a trailing space", `llms_${BODY} `],
    ["a trailing newline", `llms_${BODY}\n`],
    ["a second line", `x\nllms_${BODY}`],
    ["a Bearer header", `Bearer llms_${BODY}`],
  ])("refuses %s", (_, value) => {
    expect(looksLikeKey(value)).toBe(false);
  });
});
