import { describe, expect, mock, test } from "bun:test";

// next/navigation reaches for client React, which does not load under the
// react-server condition the suite runs with.
mock.module("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));

const { ranOnSystemCredentials } = await import("@/lib/ai/access");

const attempt = (credentialType: string, success: boolean) => ({
  provider: "anthropic",
  credentialType,
  success,
});
const flat = (...attempts: object[]) => ({
  gateway: { routing: { attempts } },
});
const nested = (...models: object[][]) => ({
  gateway: {
    routing: {
      modelAttempts: models.map((providerAttempts) => ({ providerAttempts })),
    },
  },
});

describe("ranOnSystemCredentials", () => {
  test("a system attempt that answered counts", () => {
    expect(ranOnSystemCredentials(flat(attempt("system", true)))).toBe(true);
  });

  test("a nested system attempt that answered counts", () => {
    expect(ranOnSystemCredentials(nested([attempt("system", true)]))).toBe(
      true,
    );
  });

  test("falling back from the person's key to the system's counts", () => {
    const attempts = [attempt("byok", false), attempt("system", true)];
    expect(ranOnSystemCredentials(flat(...attempts))).toBe(true);
    expect(ranOnSystemCredentials(nested(attempts))).toBe(true);
  });

  test("a system answer from a later model counts", () => {
    expect(
      ranOnSystemCredentials(
        nested([attempt("byok", false)], [attempt("system", true)]),
      ),
    ).toBe(true);
  });

  test("the person's own key does not count", () => {
    expect(ranOnSystemCredentials(flat(attempt("byok", true)))).toBe(false);
    expect(ranOnSystemCredentials(nested([attempt("byok", true)]))).toBe(false);
  });

  test("a system attempt that failed does not count", () => {
    const attempts = [attempt("system", false), attempt("byok", true)];
    expect(ranOnSystemCredentials(flat(...attempts))).toBe(false);
    expect(ranOnSystemCredentials(nested(attempts))).toBe(false);
  });

  test.each([
    [undefined],
    [null],
    [""],
    ["system"],
    [42],
    [true],
    [[]],
    [{}],
    [{ gateway: null }],
    [{ gateway: "system" }],
    [{ gateway: {} }],
    [{ gateway: { routing: null } }],
    [{ gateway: { routing: [] } }],
    [{ gateway: { routing: { attempts: null } } }],
    [{ gateway: { routing: { attempts: "system" } } }],
    [{ gateway: { routing: { attempts: [null, 1, "system", []] } } }],
    [{ gateway: { routing: { modelAttempts: [null, {}, 3] } } }],
    [{ gateway: { routing: { modelAttempts: [{ providerAttempts: null }] } } }],
    [{ anthropic: { usage: {} } }],
  ])("missing or malformed metadata does not count: %j", (metadata) => {
    expect(ranOnSystemCredentials(metadata)).toBe(false);
  });
});
