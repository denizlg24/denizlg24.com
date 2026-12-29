import {
  afterAll,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { AltUnavailable } from "../types";
import { stocktwits } from "./stocktwits";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const PAUSE = 30 * MINUTE;
const GAP = 2 * SECOND;
const LONGEST_WAIT = 20 * SECOND;

type Answer = number | "unreachable";
type Outcome = { text: string } | { error: unknown };

/** The clock only moves when a test moves it, or to wake the next sleeper. */
let clock = Date.UTC(2026, 0, 5, 12);
const moveTo = (time: number) => {
  clock = time;
  setSystemTime(clock);
};

let sleepers: { at: number; wake: () => void }[] = [];
const sleep = spyOn(Bun, "sleep").mockImplementation((until) => {
  const at = until instanceof Date ? until.getTime() : clock + until;
  return new Promise<void>((resolve) => {
    sleepers.push({ at, wake: resolve });
  });
});

let requests: { url: string; at: number; answer: Answer }[] = [];
let answerOf: (url: string, nth: number) => Answer = () => 200;
const network = spyOn(globalThis, "fetch").mockImplementation(
  Object.assign(
    async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      const answer = answerOf(url, requests.length);
      requests.push({ url, at: clock, answer });
      if (answer === "unreachable") throw new TypeError("fetch failed");
      return new Response(`${answer} from ${url}`, { status: answer });
    },
    { preconnect: () => {} },
  ),
);

/** Lets everything that can run without time passing run. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Runs the call to its end, waking sleepers in the order of their time. */
async function settle<T>(call: Promise<T>): Promise<T> {
  let done = false;
  const finished = () => {
    done = true;
  };
  call.then(finished, finished);
  for (let step = 0; step < 500; step += 1) {
    await flush();
    if (done) return call;
    sleepers.sort((a, b) => a.at - b.at);
    const next = sleepers.shift();
    if (!next) continue;
    moveTo(Math.max(clock, next.at));
    next.wake();
  }
  throw new Error("The call waits for something other than Bun.sleep");
}

const start = (url: string): Promise<Outcome> =>
  stocktwits(url).then(
    (text) => ({ text }),
    (error: unknown) => ({ error }),
  );
const ask = (path: string) => settle(start(address(path)));
const address = (path: string) => `https://api.stocktwits.com/api/2/${path}`;

const answers = (...given: Answer[]) => {
  answerOf = (_, nth) => given[nth] ?? 200;
};
const text = (path: string) => ({ text: `200 from ${address(path)}` });
const expectRefused = (outcome: Outcome) => {
  expect("error" in outcome && outcome.error).toBeInstanceOf(AltUnavailable);
};

beforeEach(() => {
  // Past any pause or wait the test before left behind.
  moveTo(clock + 2 * HOUR);
  sleepers = [];
  requests = [];
  answerOf = () => 200;
});

afterAll(() => {
  sleep.mockRestore();
  network.mockRestore();
  setSystemTime();
});

test("an answer's text is returned, from the address asked for", async () => {
  expect(await ask("a.json")).toEqual(text("a.json"));
  expect(requests.map((request) => request.url)).toEqual([address("a.json")]);
});

describe.each([403, 429])("an answer of %i", (refusal) => {
  test("is an error, and is not tried again", async () => {
    answers(refusal);
    expectRefused(await ask("a.json"));
    expect(requests).toHaveLength(1);
  });

  test("stops requests to every address for 30 minutes", async () => {
    answers(refusal);
    await ask("a.json");
    const refusedAt = clock;
    for (const after of [0, SECOND, 15 * MINUTE, PAUSE - SECOND]) {
      moveTo(refusedAt + after);
      expectRefused(await ask("a.json"));
      expectRefused(await ask("b.json"));
      expect([after, clock - refusedAt]).toEqual([after, after]);
    }
    expect(requests).toHaveLength(1);
  });

  test("lets requests through again after 30 minutes, asked in between or not", async () => {
    answers(refusal);
    await ask("a.json");
    const refusedAt = clock;
    moveTo(refusedAt + PAUSE - SECOND);
    await ask("a.json");
    moveTo(refusedAt + PAUSE + SECOND);
    expect(await ask("a.json")).toEqual(text("a.json"));
    expect(requests).toHaveLength(2);
  });

  test("a second one stops them for another 30 minutes", async () => {
    answers(refusal, refusal);
    await ask("a.json");
    moveTo(clock + PAUSE + SECOND);
    expectRefused(await ask("a.json"));
    moveTo(clock + PAUSE - SECOND);
    expectRefused(await ask("a.json"));
    expect(requests).toHaveLength(2);
    moveTo(clock + 2 * SECOND);
    expect(await ask("a.json")).toEqual(text("a.json"));
  });

  test("stops the callers already waiting their turn", async () => {
    answers(refusal);
    const outcomes = await settle(
      Promise.all(["a", "b", "c"].map((path) => start(address(path)))),
    );
    for (const outcome of outcomes) expectRefused(outcome);
    expect(requests).toHaveLength(1);
  });

  test("on the second try stops requests too", async () => {
    answers(500, refusal);
    expectRefused(await ask("a.json"));
    expect(requests).toHaveLength(2);
    moveTo(clock + PAUSE - SECOND);
    expectRefused(await ask("b.json"));
    expect(requests).toHaveLength(2);
  });

  test("stops another caller's second try", async () => {
    answerOf = (url) => (url === address("down") ? 500 : refusal);
    const outcomes = await settle(
      Promise.all([start(address("down")), start(address("refused"))]),
    );
    for (const outcome of outcomes) expectRefused(outcome);
    const first = requests.findIndex((request) => request.answer === refusal);
    expect(first).toBe(requests.length - 1);
  });
});

describe("an answer of 404", () => {
  test("is an error with that status, asked for once", async () => {
    answers(404);
    const outcome = await ask("gone.json");
    expectRefused(outcome);
    expect(outcome).toMatchObject({ error: { status: 404 } });
    expect(requests).toHaveLength(1);
  });

  test("does not stop later calls", async () => {
    answers(404);
    await ask("gone.json");
    expect(await ask("b.json")).toEqual(text("b.json"));
  });

  test("on the second try is still a 404", async () => {
    answers(503, 404);
    expect(await ask("gone.json")).toMatchObject({ error: { status: 404 } });
    expect(requests).toHaveLength(2);
    expect(await ask("b.json")).toEqual(text("b.json"));
  });
});

describe.each<[Answer]>([[500], [502], [503], ["unreachable"]])(
  "a first try that ends in %p",
  (failure) => {
    test("is followed by a second, whose text is returned", async () => {
      answers(failure);
      expect(await ask("a.json")).toEqual(text("a.json"));
      expect(requests.map((request) => request.url)).toEqual([
        address("a.json"),
        address("a.json"),
      ]);
    });

    test("and a second that fails as well is an error, without a third", async () => {
      answers(failure, failure);
      expectRefused(await ask("a.json"));
      expect(requests).toHaveLength(2);
    });

    test("does not stop later calls", async () => {
      answers(failure, failure);
      await ask("a.json");
      expect(await ask("b.json")).toEqual(text("b.json"));
      expect(requests).toHaveLength(3);
    });
  },
);

test("a second try may fail differently from the first", async () => {
  answers("unreachable", 502);
  expectRefused(await ask("a.json"));
  expect(requests).toHaveLength(2);
  expect(await ask("b.json")).toEqual(text("b.json"));
});

describe("the pace of requests", () => {
  const gaps = () =>
    requests.slice(1).map((request, i) => request.at - (requests[i]?.at ?? 0));
  const expectSpaced = () => {
    for (const gap of gaps()) expect(gap).toBeGreaterThanOrEqual(GAP);
  };
  const burst = (count: number) =>
    Array.from({ length: count }, (_, index) => `burst/${index}`);

  test("one after another are at least two seconds apart", async () => {
    for (const path of ["a", "b", "c"])
      expect(await ask(path)).toEqual(text(path));
    expect(requests).toHaveLength(3);
    expectSpaced();
  });

  test("asked for together are too, and each gets its own answer", async () => {
    const paths = burst(5);
    const outcomes = await settle(
      Promise.all(paths.map((path) => start(address(path)))),
    );
    expect(outcomes).toEqual(paths.map(text));
    expect(requests).toHaveLength(5);
    expectSpaced();
  });

  test("a second try keeps the distance as well", async () => {
    answers(500, 200, "unreachable", 200);
    await ask("a");
    await ask("b");
    expect(requests).toHaveLength(4);
    expectSpaced();
  });

  test("a caller that would wait more than 20 seconds is refused at once", async () => {
    const asked = clock;
    const refusedAt: number[] = [];
    const outcomes = await settle(
      Promise.all(
        burst(15).map(async (path) => {
          const outcome = await start(address(path));
          if ("error" in outcome) refusedAt.push(clock);
          return outcome;
        }),
      ),
    );
    const refused = outcomes.filter((outcome) => "error" in outcome);
    for (const outcome of refused) expectRefused(outcome);
    expect(refused.length).toBeGreaterThan(0);
    expect(refusedAt).toEqual(refused.map(() => asked));
    expect(requests).toHaveLength(15 - refused.length);

    expectSpaced();
    const last = (requests.at(-1)?.at ?? 0) - asked;
    expect(last).toBeLessThanOrEqual(LONGEST_WAIT);
    // One more in the same rhythm would have waited too long.
    expect(last + Math.max(...gaps())).toBeGreaterThan(LONGEST_WAIT);
  });

  test("refused callers take no turn and stop nobody", async () => {
    await settle(Promise.all(burst(15).map((path) => start(address(path)))));
    const sent = requests.length;
    const last = requests.at(-1)?.at ?? 0;
    expect(await ask("later")).toEqual(text("later"));
    expect(requests).toHaveLength(sent + 1);
    expect(clock - last).toBeLessThan(2 * Math.max(...gaps().slice(0, -1)));
  });
});
