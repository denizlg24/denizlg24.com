import { describe, expect, test } from "bun:test";

import { deploySiteRequestSchema, deploySiteResponseSchema } from "./index";

const SHA = "0123456789abcdef0123456789abcdef01234567";

describe("deploy site request", () => {
  test("an empty body is valid", () => {
    expect(deploySiteRequestSchema.parse({})).toEqual({});
  });

  test("a sha with its flags is kept as sent", () => {
    const body = { sha: SHA, force: true, reuseLive: false };
    expect(deploySiteRequestSchema.parse(body)).toEqual(body);
  });

  test("an upper case sha becomes lower case", () => {
    expect(deploySiteRequestSchema.parse({ sha: SHA.toUpperCase() }).sha).toBe(
      SHA,
    );
  });

  test.each([
    SHA.slice(1),
    `${SHA}0`,
    SHA.slice(0, 7),
    "g".repeat(40),
    "",
    "main",
    `${SHA}\n`,
    ` ${SHA}`,
  ])("the sha %j is refused", (sha) => {
    expect(deploySiteRequestSchema.safeParse({ sha }).success).toBe(false);
  });

  test("ref and sha together are refused", () => {
    expect(
      deploySiteRequestSchema.safeParse({ ref: "main", sha: SHA }).success,
    ).toBe(false);
  });

  test("the answer says whether the deployment was reused", () => {
    const deploymentId = "0c0e0000-0001-4000-8000-000000000001";
    expect(
      deploySiteResponseSchema.parse({ deploymentId, reused: true }),
    ).toEqual({ deploymentId, reused: true });
    expect(deploySiteResponseSchema.safeParse({ deploymentId }).success).toBe(
      false,
    );
  });
});
