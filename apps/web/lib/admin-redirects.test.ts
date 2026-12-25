import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { safeDestination } from "./admin-redirects";

const originalAdminUrl = process.env.WEB_PUBLIC_URL;

beforeEach(() => {
  process.env.WEB_PUBLIC_URL = "https://admin.denizlg24.com";
});

afterAll(() => {
  if (originalAdminUrl === undefined) delete process.env.WEB_PUBLIC_URL;
  else process.env.WEB_PUBLIC_URL = originalAdminUrl;
});

describe("safeDestination", () => {
  test("reduces a URL on the admin origin to its path and query", () => {
    expect(
      safeDestination(
        "https://admin.denizlg24.com/admin/dashboard/notes?tag=a%20b&page=2",
      ),
    ).toBe("/admin/dashboard/notes?tag=a%20b&page=2");
  });

  test.each([
    ["the public site", "https://denizlg24.com/admin/dashboard/notes"],
    ["an unrelated host", "https://attacker.example/admin/dashboard/notes"],
    [
      "a host that starts with the admin's",
      "https://admin.denizlg24.com.attacker.example/admin/dashboard/notes",
    ],
    [
      "a host behind admin-looking credentials",
      "https://admin.denizlg24.com@attacker.example/admin/dashboard/notes",
    ],
    ["another scheme", "http://admin.denizlg24.com/admin/dashboard/notes"],
    ["another port", "https://admin.denizlg24.com:8443/admin/dashboard/notes"],
  ])("sends %s to the dashboard", (_case, callbackUrl) => {
    expect(safeDestination(callbackUrl)).toBe("/admin/dashboard");
  });
});
