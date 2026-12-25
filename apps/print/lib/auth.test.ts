import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { AccessToken } from "@denizlg24/auth/next";

import { isFamilyToken } from "./auth";

const TENANT = "tenant-print";
const OWNER = "user-owner";
const VARIABLES = ["PRINT_TENANT_ID", "PRINT_OWNER_SUBJECT"] as const;

const saved = new Map<string, string | undefined>();

beforeEach(() => {
  for (const name of VARIABLES) saved.set(name, process.env[name]);
  process.env.PRINT_TENANT_ID = TENANT;
  process.env.PRINT_OWNER_SUBJECT = OWNER;
});

afterEach(() => {
  for (const name of VARIABLES) {
    const value = saved.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const token = (overrides: Partial<AccessToken> = {}): AccessToken => ({
  userId: "user-aunt",
  clientId: "client-print",
  tenant: TENANT,
  scopes: ["openid"],
  sessionId: "session-1",
  machine: false,
  expiresAt: 4102444800,
  claims: { app_audience: "family" },
  ...overrides,
});

describe("isFamilyToken", () => {
  it("admits someone invited through the audience", () => {
    expect(isFamilyToken(token())).toBe(true);
  });

  it("admits the owner without an audience", () => {
    expect(isFamilyToken(token({ userId: OWNER, claims: {} }))).toBe(true);
  });

  it("admits invited people when no owner is set", () => {
    delete process.env.PRINT_OWNER_SUBJECT;
    expect(isFamilyToken(token())).toBe(true);
  });

  it("refuses an account without an audience", () => {
    expect(isFamilyToken(token({ claims: {} }))).toBe(false);
  });

  it.each([
    ["an empty string", ""],
    ["null", null],
    ["true", true],
    ["a number", 1],
    ["a list", ["family"]],
    ["an object", { id: "family" }],
  ])("refuses an audience that is %s", (_, audience) => {
    expect(isFamilyToken(token({ claims: { app_audience: audience } }))).toBe(
      false,
    );
  });

  it("does not take the standard aud claim for the audience", () => {
    expect(
      isFamilyToken(token({ claims: { aud: "https://print.denizlg24.com" } })),
    ).toBe(false);
  });

  it("refuses a machine, whatever it carries", () => {
    expect(isFamilyToken(token({ machine: true }))).toBe(false);
    expect(
      isFamilyToken(token({ machine: true, userId: OWNER, claims: {} })),
    ).toBe(false);
  });

  it.each(["tenant-other", "", null])("refuses the tenant %p", (tenant) => {
    expect(isFamilyToken(token({ tenant }))).toBe(false);
    expect(isFamilyToken(token({ tenant, userId: OWNER }))).toBe(false);
  });

  it.each([TENANT, "", "undefined", null])(
    "refuses everybody, tenant %p included, when PRINT_TENANT_ID is unset",
    (tenant) => {
      delete process.env.PRINT_TENANT_ID;
      expect(isFamilyToken(token({ tenant }))).toBe(false);
      expect(isFamilyToken(token({ tenant, userId: OWNER }))).toBe(false);
    },
  );

  it.each([TENANT, "", null])(
    "refuses everybody, tenant %p included, when PRINT_TENANT_ID is empty",
    (tenant) => {
      process.env.PRINT_TENANT_ID = "";
      expect(isFamilyToken(token({ tenant }))).toBe(false);
      expect(isFamilyToken(token({ tenant, userId: OWNER }))).toBe(false);
    },
  );

  it.each(["", "undefined", "null"])(
    "does not take the user %p for the owner when none is set",
    (userId) => {
      delete process.env.PRINT_OWNER_SUBJECT;
      expect(isFamilyToken(token({ userId, claims: {} }))).toBe(false);
    },
  );

  it("does not take an empty user for an empty owner", () => {
    process.env.PRINT_OWNER_SUBJECT = "";
    expect(isFamilyToken(token({ userId: "", claims: {} }))).toBe(false);
  });
});
