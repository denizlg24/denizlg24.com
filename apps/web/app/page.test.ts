import { describe, expect, mock, test } from "bun:test";

const redirectMock = mock((url: string): never => {
  throw new Error(`REDIRECT ${url}`);
});

// `bun test` keeps module mocks for every later file, so the rest of
// next/navigation stays real.
const navigation = await import("next/navigation");
mock.module("next/navigation", () => ({
  ...navigation,
  redirect: redirectMock,
}));

const { default: Home } = await import("./page");

describe("home page", () => {
  test("redirects to the admin dashboard", () => {
    expect(() => Home()).toThrow("REDIRECT /admin/dashboard");
    expect(redirectMock).toHaveBeenCalledTimes(1);
    expect(redirectMock.mock.calls[0]?.[0]).toBe("/admin/dashboard");
  });
});
