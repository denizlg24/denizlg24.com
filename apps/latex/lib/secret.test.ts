import { describe, expect, test } from "bun:test";
import { seal, sign, unseal, verify } from "@/lib/secret";

process.env.LATEX_SECRET ??= "0123456789012345678901234567890123456789";

const PAYLOADS = ["hello", "", "a.b.c", '{"é":"😀"}', "x".repeat(10_000)];

const BASE64 =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

// Flips the top bit of a base64 digit: its low bits can be padding, and a
// change there would alter no data.
function changedAt(token: string, at: number) {
  const digit = BASE64.indexOf(token[at] ?? "");
  const other = digit < 0 ? "A" : BASE64[digit ^ 32];
  return token.slice(0, at) + other + token.slice(at + 1);
}

describe("signing", () => {
  test.each(PAYLOADS)("a signed payload is read back: %#", (payload) => {
    expect(verify("purpose", sign("purpose", payload))).toBe(payload);
  });

  test("a token for one purpose is refused for another", () => {
    const token = sign("invite", "payload");
    expect(verify("ticket", token)).toBeNull();
    expect(verify("", token)).toBeNull();
    expect(verify("invit", token)).toBeNull();
  });

  test("purpose and payload cannot be traded for one another", () => {
    const token = sign("a", "b.c");
    for (const purpose of ["a.b", "ab", "a.b.c"])
      expect(verify(purpose, token)).toBeNull();
  });

  test("a token changed anywhere is refused", () => {
    const token = sign("purpose", "a payload");
    for (let at = 0; at < token.length; at++)
      expect(verify("purpose", changedAt(token, at))).toBeNull();
  });

  test("a truncated token is refused", () => {
    const token = sign("purpose", "a payload");
    for (let length = 0; length < token.length; length++)
      expect(verify("purpose", token.slice(0, length))).toBeNull();
  });

  test("the signature of one payload does not fit another", () => {
    const one = sign("purpose", "one");
    const two = sign("purpose", "two");
    const cutOne = one.lastIndexOf(".");
    const cutTwo = two.lastIndexOf(".");
    expect(cutOne).toBeGreaterThan(0);
    expect(
      verify("purpose", one.slice(0, cutOne) + two.slice(cutTwo)),
    ).toBeNull();
  });

  test.each(["", ".", "..", "garbage", "a.b", "a.b.c", "😀.😀"])(
    "%j is refused",
    (token) => {
      expect(verify("purpose", token)).toBeNull();
    },
  );
});

describe("sealing", () => {
  test.each(PAYLOADS)("sealed text opens with its context: %#", (plain) => {
    expect(unseal(seal(plain, "person:1"), "person:1")).toBe(plain);
  });

  test("another context does not open it", () => {
    const sealed = seal("secret key", "person:1");
    expect(unseal(sealed, "person:2")).toBeNull();
    expect(unseal(sealed, "")).toBeNull();
  });

  test("the same text sealed twice looks different, and both open", () => {
    const one = seal("secret key", "c");
    const two = seal("secret key", "c");
    expect(one).not.toBe(two);
    expect([unseal(one, "c"), unseal(two, "c")]).toEqual([
      "secret key",
      "secret key",
    ]);
  });

  test("the sealed form does not contain the text, plain or encoded", () => {
    const plain = "a-very-recognisable-secret";
    const sealed = seal(plain, "c");
    expect(sealed).not.toContain(plain);
    expect(sealed).not.toContain(Buffer.from(plain).toString("hex"));
    for (const encoding of ["base64", "base64url", "latin1"] as const)
      expect(Buffer.from(sealed, encoding).toString("latin1")).not.toContain(
        plain,
      );
  });

  test("a sealed text changed anywhere does not open", () => {
    const sealed = seal("secret key", "c");
    for (let at = 0; at < sealed.length; at++)
      expect(unseal(changedAt(sealed, at), "c")).toBeNull();
  });

  test("a truncated sealed text does not open", () => {
    const sealed = seal("secret key", "c");
    for (let length = 0; length < sealed.length; length++)
      expect(unseal(sealed.slice(0, length), "c")).toBeNull();
  });

  test.each(["", ".", "garbage", "a.b.c", "😀"])("%j does not open", (text) => {
    expect(unseal(text, "c")).toBeNull();
  });
});
