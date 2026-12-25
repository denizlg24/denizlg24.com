import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { adminOrigin } from "./admin-origin";

const original = process.env.ADMIN_ORIGIN;

beforeEach(() => {
  delete process.env.ADMIN_ORIGIN;
});

afterAll(() => {
  if (original === undefined) delete process.env.ADMIN_ORIGIN;
  else process.env.ADMIN_ORIGIN = original;
});

describe("adminOrigin", () => {
  test("defaults to the admin host", () => {
    expect(adminOrigin()).toBe("https://admin.denizlg24.com");
  });

  test("defaults to the admin host when configured empty", () => {
    process.env.ADMIN_ORIGIN = "";
    expect(adminOrigin()).toBe("https://admin.denizlg24.com");
  });

  test.each([
    "http://localhost:3000",
    "http://localhost:3000/",
    "http://localhost:3000///",
  ])("drops trailing slashes from %s", (configured) => {
    process.env.ADMIN_ORIGIN = configured;
    expect(adminOrigin()).toBe("http://localhost:3000");
  });
});
