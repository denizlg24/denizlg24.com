import {
  afterEach,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { z } from "zod";
import { dataStoreDurable, writeDocument } from "../store";
import { cached } from "./cache";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.UTC(2026, 11, 29, 12);

const schema = z.object({ version: z.string() });
const held = { version: "held" };
const loaded = { version: "loaded" };

type Ttl = Parameters<typeof cached<typeof schema>>[0]["ttlMs"];

/** A failed load cools its source down, so each test has a source of its own. */
let sources = 0;
const newSource = () => {
  sources += 1;
  return `cache-test-${sources}`;
};

/** Puts a copy in the store as if it had been read at `at`. */
async function hold(source: string, key: string, at: number) {
  setSystemTime(at);
  await writeDocument(source, key, held);
  setSystemTime(NOW);
}

async function ask(
  source: string,
  key: string,
  ttlMs: Ttl,
  load: () => Promise<z.infer<typeof schema>> = async () => loaded,
) {
  let loads = 0;
  const result = await cached({
    source,
    key,
    ttlMs,
    schema,
    load: () => {
      loads += 1;
      return load();
    },
  });
  return { result, loads };
}

const fresh = (at: number) => ({
  result: { value: held, fetchedAt: at, stale: false },
  loads: 0,
});
const reloaded = {
  result: { value: loaded, fetchedAt: NOW, stale: false },
  loads: 1,
};

beforeAll(() => {
  // Without a database attached the store is in memory.
  expect(dataStoreDurable()).toBe(false);
});

afterEach(() => {
  setSystemTime();
});

describe.each<[string, (ms: number) => Ttl]>([
  ["a number", (ms) => ms],
  ["a function", (ms) => () => ms],
])("a time to live given as %s", (_, ttlOf) => {
  test("serves a held copy younger than it without loading", async () => {
    const source = newSource();
    const at = NOW - HOUR;
    await hold(source, "a", at);
    expect(await ask(source, "a", ttlOf(HOUR + 1))).toEqual(fresh(at));
  });

  test("reloads a copy of exactly that age", async () => {
    const source = newSource();
    await hold(source, "a", NOW - HOUR);
    expect(await ask(source, "a", ttlOf(HOUR))).toEqual(reloaded);
  });

  test("reloads an older copy", async () => {
    const source = newSource();
    await hold(source, "a", NOW - 2 * HOUR);
    expect(await ask(source, "a", ttlOf(HOUR))).toEqual(reloaded);
  });

  test("loads when nothing is held, and keeps the answer", async () => {
    setSystemTime(NOW);
    const source = newSource();
    expect(await ask(source, "a", ttlOf(HOUR))).toEqual(reloaded);
    setSystemTime(NOW + HOUR - 1);
    expect(await ask(source, "a", ttlOf(HOUR))).toEqual({
      ...reloaded,
      loads: 0,
    });
  });

  test("a failed reload serves the old copy, marked stale", async () => {
    const source = newSource();
    const at = NOW - 2 * HOUR;
    await hold(source, "a", at);
    expect(
      await ask(source, "a", ttlOf(HOUR), async () => {
        throw new Error("The source is down");
      }),
    ).toEqual({
      result: { value: held, fetchedAt: at, stale: true },
      loads: 1,
    });
  });
});

describe("a time to live that depends on when the copy was read", () => {
  const cut = NOW - 3 * HOUR;
  /** Copies from before the cut last a minute, later ones a day. */
  const ttl = (fetchedAt: number) => (fetchedAt < cut ? MINUTE : 24 * HOUR);

  test("is asked with the time the held copy was read", async () => {
    const source = newSource();
    const at = NOW - 90 * MINUTE;
    await hold(source, "a", at);
    const asked: number[] = [];
    await ask(source, "a", (fetchedAt) => {
      asked.push(fetchedAt);
      return 24 * HOUR;
    });
    expect([...new Set(asked)]).toEqual([at]);
  });

  test("reloads an early copy and keeps a later one at the same moment", async () => {
    const source = newSource();
    await hold(source, "early", cut - 1);
    await hold(source, "later", cut);
    expect(await ask(source, "early", ttl)).toEqual(reloaded);
    expect(await ask(source, "later", ttl)).toEqual(fresh(cut));
  });

  test("judges the reloaded copy by its own time", async () => {
    const source = newSource();
    await hold(source, "a", cut - 1);
    expect(await ask(source, "a", ttl)).toEqual(reloaded);
    setSystemTime(NOW + HOUR);
    expect(await ask(source, "a", ttl)).toEqual({ ...reloaded, loads: 0 });
  });

  test("an early copy whose reload fails is still served, as stale", async () => {
    const source = newSource();
    await hold(source, "a", cut - 1);
    expect(
      await ask(source, "a", ttl, async () => {
        throw new Error("The source is down");
      }),
    ).toEqual({
      result: { value: held, fetchedAt: cut - 1, stale: true },
      loads: 1,
    });
  });
});
