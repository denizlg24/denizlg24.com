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
const envNames = ["STOCKWATCHER_ADMIN_SUBJECTS", "DENIZ_OIDC_ISSUER"] as const;
const originalEnv = envNames.map((name) => [name, process.env[name]] as const);

const setEnv = (name: (typeof envNames)[number], value: string | undefined) => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};

const identity = (id: string, demo = false): Identity => ({
  id,
  name: "Someone",
  email: "someone@example.test",
  emailVerified: true,
  demo,
});
const admin = identity(`${issuer}|owner-1`);
const member = identity(`${issuer}|member-2`);
const preview = identity("demo", true);

const licensed = [
  "options.tape",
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
  "options.tape-archive",
  "options",
  "congress.trades",
  "congress.options.tape",
  "ibkrx.y",
  "ibkr-borrow",
  "shorts.ibkr",
];
const adminLists: [string, string | undefined][] = [
  ["unset", undefined],
  ["empty", ""],
  ["the admin's subject", "owner-1"],
  ["the admin's full id", admin.id],
  ["only somebody else", "stranger-9"],
];

beforeAll(async () => {
  ({ mayReadDataset } = await import("./licensed-data"));
});

beforeEach(() => {
  setEnv("DENIZ_OIDC_ISSUER", issuer);
  setEnv("STOCKWATCHER_ADMIN_SUBJECTS", "owner-1");
});

afterEach(() => {
  for (const [name, value] of originalEnv) setEnv(name, value);
});

describe("licensed datasets", () => {
  test.each(licensed)("a signed-in admin may read %s", (dataset) => {
    expect(mayReadDataset(admin, dataset)).toBe(true);
  });

  test.each(licensed)("a signed-in non-admin may read %s", (dataset) => {
    expect(mayReadDataset(member, dataset)).toBe(true);
  });

  test.each(licensed)("a demo identity may not read %s", (dataset) => {
    expect(mayReadDataset(preview, dataset)).toBe(false);
  });
});

describe("every other dataset", () => {
  test.each(open)("a signed-in admin may read %s", (dataset) => {
    expect(mayReadDataset(admin, dataset)).toBe(true);
  });

  test.each(open)("a signed-in non-admin may read %s", (dataset) => {
    expect(mayReadDataset(member, dataset)).toBe(true);
  });

  test.each(open)("a demo identity may read %s", (dataset) => {
    expect(mayReadDataset(preview, dataset)).toBe(true);
  });
});

describe("the admin list decides nothing", () => {
  test.each(adminLists)(
    "every signed-in identity reads licensed data when it is: %s",
    (_, subjects) => {
      setEnv("STOCKWATCHER_ADMIN_SUBJECTS", subjects);
      for (const reader of [admin, member])
        for (const dataset of licensed)
          expect({
            reader: reader.id,
            dataset,
            allowed: mayReadDataset(reader, dataset),
          }).toEqual({ reader: reader.id, dataset, allowed: true });
    },
  );

  test.each(adminLists)(
    "a demo identity reads only open data when it is: %s",
    (_, subjects) => {
      setEnv("STOCKWATCHER_ADMIN_SUBJECTS", subjects);
      for (const dataset of licensed)
        expect({ dataset, allowed: mayReadDataset(preview, dataset) }).toEqual({
          dataset,
          allowed: false,
        });
      for (const dataset of open)
        expect({ dataset, allowed: mayReadDataset(preview, dataset) }).toEqual({
          dataset,
          allowed: true,
        });
    },
  );

  test("listing a demo identity, by subject or full id, does not let it in", () => {
    for (const subjects of ["owner-1", admin.id, "demo"]) {
      setEnv("STOCKWATCHER_ADMIN_SUBJECTS", subjects);
      for (const demo of [preview, identity(admin.id, true)])
        for (const dataset of licensed)
          expect({
            subjects,
            dataset,
            allowed: mayReadDataset(demo, dataset),
          }).toEqual({ subjects, dataset, allowed: false });
    }
  });
});
