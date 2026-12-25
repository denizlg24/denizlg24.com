import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { SITE_CLIENT_IP_HEADER, SITE_SECRET_HEADER } from "@repo/schemas/site";
import { hasSiteSecret, visitorAddress } from "./site-request";

const originalSecret = process.env.REVALIDATE_SECRET;

function setSecret(value: string | undefined) {
  if (value === undefined) delete process.env.REVALIDATE_SECRET;
  else process.env.REVALIDATE_SECRET = value;
}

beforeEach(() => setSecret("site-secret"));
afterAll(() => setSecret(originalSecret));

describe("hasSiteSecret", () => {
  test("accepts the configured secret", () => {
    expect(
      hasSiteSecret(new Headers({ [SITE_SECRET_HEADER]: "site-secret" })),
    ).toBe(true);
  });

  test("ignores whitespace around the configured secret", () => {
    setSecret("  site-secret\n");
    expect(
      hasSiteSecret(new Headers({ [SITE_SECRET_HEADER]: "site-secret" })),
    ).toBe(true);
  });

  test("refuses a request without the secret header", () => {
    expect(hasSiteSecret(new Headers())).toBe(false);
  });

  test.each([
    ["the same length", "site-secreT"],
    ["a shorter prefix", "site-secre"],
    ["a longer value", "site-secret-"],
    ["an empty value", ""],
    ["a multi-byte value of the same length", "site-secreé"],
  ])("refuses a wrong secret: %s", (_case, value) => {
    expect(hasSiteSecret(new Headers({ [SITE_SECRET_HEADER]: value }))).toBe(
      false,
    );
  });

  test.each([
    ["unset", undefined],
    ["empty", ""],
    ["blank", "   "],
  ])("refuses everything while the secret is %s", (_case, configured) => {
    setSecret(configured);
    for (const value of ["", "undefined", "site-secret"]) {
      expect(hasSiteSecret(new Headers({ [SITE_SECRET_HEADER]: value }))).toBe(
        false,
      );
    }
    expect(hasSiteSecret(new Headers())).toBe(false);
  });
});

describe("visitorAddress", () => {
  const everySource = {
    "cf-connecting-ip": "203.0.113.2",
    "x-real-ip": "203.0.113.3",
    "x-forwarded-for": "203.0.113.4, 10.0.0.1",
  };

  test("prefers the address the site vouches for", () => {
    expect(
      visitorAddress(
        new Headers({
          ...everySource,
          [SITE_CLIENT_IP_HEADER]: "203.0.113.1",
          [SITE_SECRET_HEADER]: "site-secret",
        }),
      ),
    ).toBe("203.0.113.1");
  });

  test("ignores a client address sent without the secret", () => {
    expect(
      visitorAddress(
        new Headers({
          ...everySource,
          [SITE_CLIENT_IP_HEADER]: "203.0.113.1",
        }),
      ),
    ).toBe("203.0.113.2");
  });

  test("ignores a client address sent with a wrong secret", () => {
    expect(
      visitorAddress(
        new Headers({
          [SITE_CLIENT_IP_HEADER]: "203.0.113.1",
          [SITE_SECRET_HEADER]: "guess",
        }),
      ),
    ).toBe("unknown");
  });

  test("ignores a client address while no secret is configured", () => {
    setSecret(undefined);
    expect(
      visitorAddress(
        new Headers({
          ...everySource,
          [SITE_CLIENT_IP_HEADER]: "203.0.113.1",
          [SITE_SECRET_HEADER]: "",
        }),
      ),
    ).toBe("203.0.113.2");
  });

  test("falls back to cf-connecting-ip when the site sends no address", () => {
    expect(
      visitorAddress(
        new Headers({ ...everySource, [SITE_SECRET_HEADER]: "site-secret" }),
      ),
    ).toBe("203.0.113.2");
  });

  test("uses x-real-ip ahead of x-forwarded-for", () => {
    expect(
      visitorAddress(
        new Headers({
          "x-real-ip": "203.0.113.3",
          "x-forwarded-for": "203.0.113.4",
        }),
      ),
    ).toBe("203.0.113.3");
  });

  test("uses the first x-forwarded-for entry, trimmed", () => {
    expect(
      visitorAddress(
        new Headers({ "x-forwarded-for": " 203.0.113.4 , 10.0.0.1, 10.0.0.2" }),
      ),
    ).toBe("203.0.113.4");
  });

  test("keeps an IPv6 address whole", () => {
    expect(
      visitorAddress(new Headers({ "x-forwarded-for": "2001:db8::1, ::1" })),
    ).toBe("2001:db8::1");
  });

  test("is unknown without any address header", () => {
    expect(visitorAddress(new Headers())).toBe("unknown");
  });
});
