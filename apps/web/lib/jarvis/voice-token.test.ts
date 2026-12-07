import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

process.env.MONGODB_URI ??= "mongodb://127.0.0.1:27017/test";
process.env.MONGO_RESOURCE_URI ??= "mongodb://127.0.0.1:27017/test-resources";

mock.module("server-only", () => ({}));

const { mintVoiceTurnToken, verifyVoiceTurnToken } = await import(
  "./voice-token"
);

const SECRET = "voice-token-test-secret-0123456789abcdef";
const OTHER_SECRET = "a-rotated-secret-fedcba9876543210-zyxw";
const NOW = Date.UTC(2026, 11, 7, 9, 0, 0);
const MINUTE = 60_000;

function halves(token: string): [string, string] {
  const dot = token.indexOf(".");
  expect(dot).toBeGreaterThan(0);
  expect(token.indexOf(".", dot + 1)).toBe(-1);
  return [token.slice(0, dot), token.slice(dot + 1)];
}

function replaceAt(text: string, index: number): string {
  const current = text[index];
  const replacement = current === "A" ? "B" : "A";
  return `${text.slice(0, index)}${replacement}${text.slice(index + 1)}`;
}

let savedSecret: string | undefined;

beforeEach(() => {
  savedSecret = process.env.WEB_OAUTH_CLIENT_SECRET;
  process.env.WEB_OAUTH_CLIENT_SECRET = SECRET;
});

afterEach(() => {
  if (savedSecret === undefined) delete process.env.WEB_OAUTH_CLIENT_SECRET;
  else process.env.WEB_OAUTH_CLIENT_SECRET = savedSecret;
});

describe("voice turn token: round trip", () => {
  test("a freshly minted token verifies to its conversation id", () => {
    expect(verifyVoiceTurnToken(mintVoiceTurnToken("c1"))).toBe("c1");
  });

  test.each([
    "675f0c1e2a9b4c0012ab34cd",
    "3f2a1b9c-7d4e-4f10-9a2b-6c8d0e1f2a3b",
  ])("round-trips the conversation id %p", (conversationId) => {
    expect(
      verifyVoiceTurnToken(mintVoiceTurnToken(conversationId, NOW), NOW),
    ).toBe(conversationId);
  });

  test("different conversations get different tokens", () => {
    expect(mintVoiceTurnToken("c1", NOW)).not.toBe(
      mintVoiceTurnToken("c2", NOW),
    );
  });
});

describe("voice turn token: lifetime", () => {
  test("still verifies 74 minutes after minting", () => {
    const token = mintVoiceTurnToken("c1", NOW);
    expect(verifyVoiceTurnToken(token, NOW + 74 * MINUTE)).toBe("c1");
  });

  test("no longer verifies 76 minutes after minting", () => {
    const token = mintVoiceTurnToken("c1", NOW);
    expect(verifyVoiceTurnToken(token, NOW + 76 * MINUTE)).toBeNull();
  });

  test("no longer verifies a day after minting", () => {
    const token = mintVoiceTurnToken("c1", NOW);
    expect(verifyVoiceTurnToken(token, NOW + 24 * 60 * MINUTE)).toBeNull();
  });
});

describe("voice turn token: secret", () => {
  test("minting without WEB_OAUTH_CLIENT_SECRET throws", () => {
    delete process.env.WEB_OAUTH_CLIENT_SECRET;
    expect(() => mintVoiceTurnToken("c1", NOW)).toThrow();
  });

  test("a token minted before the secret rotates does not verify after", () => {
    const token = mintVoiceTurnToken("c1", NOW);
    process.env.WEB_OAUTH_CLIENT_SECRET = OTHER_SECRET;
    expect(verifyVoiceTurnToken(token, NOW + MINUTE)).toBeNull();
  });

  test("a token minted under the rotated secret verifies under it", () => {
    process.env.WEB_OAUTH_CLIENT_SECRET = OTHER_SECRET;
    const token = mintVoiceTurnToken("c1", NOW);
    expect(verifyVoiceTurnToken(token, NOW + MINUTE)).toBe("c1");
  });
});

describe("voice turn token: tampering", () => {
  test("changing the first character of the payload is refused", () => {
    const [payload, signature] = halves(mintVoiceTurnToken("c1", NOW));
    expect(
      verifyVoiceTurnToken(`${replaceAt(payload, 0)}.${signature}`, NOW),
    ).toBeNull();
  });

  test("changing a middle character of the payload is refused", () => {
    const [payload, signature] = halves(mintVoiceTurnToken("c1", NOW));
    const middle = Math.floor(payload.length / 2);
    expect(
      verifyVoiceTurnToken(`${replaceAt(payload, middle)}.${signature}`, NOW),
    ).toBeNull();
  });

  test("changing the first character of the signature is refused", () => {
    const [payload, signature] = halves(mintVoiceTurnToken("c1", NOW));
    expect(
      verifyVoiceTurnToken(`${payload}.${replaceAt(signature, 0)}`, NOW),
    ).toBeNull();
  });

  test("changing a middle character of the signature is refused", () => {
    const [payload, signature] = halves(mintVoiceTurnToken("c1", NOW));
    const middle = Math.floor(signature.length / 2);
    expect(
      verifyVoiceTurnToken(`${payload}.${replaceAt(signature, middle)}`, NOW),
    ).toBeNull();
  });

  test("one token's payload with another token's signature is refused", () => {
    const [payloadOne] = halves(mintVoiceTurnToken("c1", NOW));
    const [, signatureTwo] = halves(mintVoiceTurnToken("c2", NOW));
    expect(
      verifyVoiceTurnToken(`${payloadOne}.${signatureTwo}`, NOW),
    ).toBeNull();
  });

  test("an extra dotted part is refused", () => {
    const token = mintVoiceTurnToken("c1", NOW);
    expect(verifyVoiceTurnToken(`${token}.part`, NOW)).toBeNull();
  });

  test("a dropped signature is refused", () => {
    const [payload] = halves(mintVoiceTurnToken("c1", NOW));
    expect(verifyVoiceTurnToken(`${payload}.`, NOW)).toBeNull();
    expect(verifyVoiceTurnToken(payload, NOW)).toBeNull();
  });

  test("a dropped payload is refused", () => {
    const [, signature] = halves(mintVoiceTurnToken("c1", NOW));
    expect(verifyVoiceTurnToken(`.${signature}`, NOW)).toBeNull();
  });
});

describe("voice turn token: garbage", () => {
  test.each([
    "",
    "nodot",
    ".",
    "..",
    "a.b",
    "a.b.c",
    "!!!.???",
    "eyJ.eyJ",
    "\u0000.\u0000",
    "🙂.🙂",
    `${"x".repeat(10_000)}.${"y".repeat(10_000)}`,
  ])("returns null without throwing for %p", (token) => {
    expect(() => verifyVoiceTurnToken(token, NOW)).not.toThrow();
    expect(verifyVoiceTurnToken(token, NOW)).toBeNull();
  });
});
