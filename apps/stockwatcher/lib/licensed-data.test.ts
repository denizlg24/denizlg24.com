import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import type { Identity } from "./db";

mock.module("server-only", () => ({}));

type LicensedData = typeof import("./licensed-data");
let mayReadDataset: LicensedData["mayReadDataset"];

const issuer = "https://issuer.example.test/api/auth";
const otherIssuer = "https://elsewhere.example.test/api/auth";
const envNames = ["STOCKWATCHER_ADMIN_SUBJECTS", "DENIZ_OIDC_ISSUER"] as const;
const originalEnv = envNames.map((name) => [name, process.env[name]] as const);

const setEnv = (name: (typeof envNames)[number], value: string | undefined) => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};
const admins = (value: string | undefined) =>
  setEnv("STOCKWATCHER_ADMIN_SUBJECTS", value);

const identity = (id: string, demo = false): Identity => ({
  id,
  name: "Someone",
  email: "someone@example.test",
  emailVerified: true,
  demo,
});
const owner = identity(`${issuer}|owner-1`);
const member = identity(`${issuer}|member-2`);

const tape = "options.tape";
const licensed = [
  tape,
  "options.tape.market",
  "options.tape.orders",
  "options.tape.symbol.minutes",
  "ibkr",
  "ibkr.quotes",
  "ibkr.bonds",
];
const open = [
  "options.flow",
  "options.board",
  "options.tapestry",
  "options.tapes",
  "options",
  "congress.trades",
  "congress.options.tape",
  "ibkrx.y",
];

beforeAll(async () => {
  ({ mayReadDataset } = await import("./licensed-data"));
});

beforeEach(() => {
  setEnv("DENIZ_OIDC_ISSUER", issuer);
  admins("owner-1");
});

afterEach(() => {
  for (const [name, value] of originalEnv) setEnv(name, value);
});

describe("licensed datasets", () => {
  test.each(licensed)("an admin may read %s", (dataset) => {
    expect(mayReadDataset(owner, dataset)).toBe(true);
  });

  test.each(licensed)("a signed-in non-admin may not read %s", (dataset) => {
    expect(mayReadDataset(member, dataset)).toBe(false);
  });

  test.each(licensed)("a demo identity may not read %s", (dataset) => {
    expect(mayReadDataset(identity("demo", true), dataset)).toBe(false);
  });
});

describe("every other dataset", () => {
  test.each(open)("an admin may read %s", (dataset) => {
    expect(mayReadDataset(owner, dataset)).toBe(true);
  });

  test.each(open)("a non-admin may read %s", (dataset) => {
    expect(mayReadDataset(member, dataset)).toBe(true);
  });

  test.each(open)("a demo identity may read %s", (dataset) => {
    expect(mayReadDataset(identity("demo", true), dataset)).toBe(true);
  });

  test.each(open)("%s stays readable with no admins configured", (dataset) => {
    admins(undefined);
    expect(mayReadDataset(member, dataset)).toBe(true);
  });
});

describe("who counts as an admin", () => {
  test("nobody when the list is unset", () => {
    admins(undefined);
    expect(mayReadDataset(owner, tape)).toBe(false);
  });

  test("nobody when the list is empty", () => {
    admins("");
    expect(mayReadDataset(owner, tape)).toBe(false);
  });

  test("an identity listed by its full id", () => {
    admins(owner.id);
    expect(mayReadDataset(owner, tape)).toBe(true);
    expect(mayReadDataset(member, tape)).toBe(false);
  });

  test("every identity in a comma-separated list mixing both forms", () => {
    admins(`first-0,owner-1,${member.id}`);
    expect(mayReadDataset(identity(`${issuer}|first-0`), tape)).toBe(true);
    expect(mayReadDataset(owner, tape)).toBe(true);
    expect(mayReadDataset(member, tape)).toBe(true);
    expect(mayReadDataset(identity(`${issuer}|absent-9`), tape)).toBe(false);
  });

  test("not a demo identity whose subject is listed", () => {
    expect(mayReadDataset(identity(owner.id, true), tape)).toBe(false);
  });

  test("not a demo identity whose full id is listed", () => {
    admins(`demo,${owner.id}`);
    expect(mayReadDataset(identity("demo", true), tape)).toBe(false);
    expect(mayReadDataset(identity(owner.id, true), tape)).toBe(false);
  });

  test("not the same subject from another issuer", () => {
    expect(mayReadDataset(identity(`${otherIssuer}|owner-1`), tape)).toBe(
      false,
    );
  });

  test("not another issuer's subject when the full id listed is ours", () => {
    admins(owner.id);
    expect(mayReadDataset(identity(`${otherIssuer}|owner-1`), tape)).toBe(
      false,
    );
  });

  test("not an issuer that only starts like the configured one", () => {
    expect(mayReadDataset(identity(`${issuer}.evil|owner-1`), tape)).toBe(
      false,
    );
    expect(mayReadDataset(identity(`${issuer}|x|owner-1`), tape)).toBe(false);
  });

  test("not a subject that only partly matches a listed one", () => {
    for (const subject of ["owner", "owner-", "owner-11", "my-owner-1"])
      expect(mayReadDataset(identity(`${issuer}|${subject}`), tape)).toBe(
        false,
      );
  });

  test("the configured issuer decides whose subjects match", () => {
    setEnv("DENIZ_OIDC_ISSUER", otherIssuer);
    expect(mayReadDataset(identity(`${otherIssuer}|owner-1`), tape)).toBe(true);
    expect(mayReadDataset(owner, tape)).toBe(false);
  });
});
