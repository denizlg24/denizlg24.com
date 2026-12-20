import { describe, expect, it } from "bun:test";

import { QueryFamily } from "./query";

interface Pending<T> {
  key: string;
  resolve: (value: T) => void;
}

/** A fetcher whose responses the test settles by hand, in any order. */
function controlledFetcher<T>() {
  const calls: Pending<T>[] = [];
  const fetcher = (key: string): Promise<T> =>
    new Promise<T>((resolve) => {
      calls.push({ key, resolve });
    });
  return { calls, fetcher };
}

function callAt<T>(calls: Pending<T>[], index: number): Pending<T> {
  const call = calls[index];
  if (!call) throw new Error(`no fetch #${index + 1}; saw ${calls.length}`);
  return call;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Subscribes as a mounted useQuery would, so the key is observed. */
function observe<T>(family: QueryFamily<T>, key: string): () => void {
  return family.subscribe(key, () => {});
}

describe("QueryFamily.prime", () => {
  it("keeps the primed value when a load in flight answers late", async () => {
    const { calls, fetcher } = controlledFetcher<string>();
    const family = new QueryFamily(fetcher);
    const stop = observe(family, "k");

    const loading = family.load("k");
    expect(calls).toHaveLength(1);

    family.prime("k", "primed");
    expect(family.snapshot("k").data).toBe("primed");

    callAt(calls, 0).resolve("stale");
    await loading;
    await flush();

    expect(family.snapshot("k").data).toBe("primed");
    stop();
  });

  it("leaves other keys' late responses alone", async () => {
    const { calls, fetcher } = controlledFetcher<string>();
    const family = new QueryFamily(fetcher);
    const stopA = observe(family, "a");
    const stopB = observe(family, "b");

    const loadingA = family.load("a");
    const loadingB = family.load("b");
    family.prime("a", "primed");

    const callB = calls.find((call) => call.key === "b");
    const callA = calls.find((call) => call.key === "a");
    if (!callA || !callB) throw new Error("expected a fetch for a and b");
    callA.resolve("late a");
    callB.resolve("fresh b");
    await Promise.all([loadingA, loadingB]);
    await flush();

    expect(family.snapshot("a").data).toBe("primed");
    expect(family.snapshot("b").data).toBe("fresh b");
    stopA();
    stopB();
  });
});

describe("QueryFamily.invalidate", () => {
  it("runs exactly one more fetch after a load in flight settles", async () => {
    const { calls, fetcher } = controlledFetcher<number>();
    const family = new QueryFamily(fetcher);
    const stop = observe(family, "k");

    const loading = family.load("k");
    expect(calls).toHaveLength(1);

    family.invalidate("k");
    await flush();
    expect(calls).toHaveLength(1);

    callAt(calls, 0).resolve(1);
    await flush();
    expect(calls).toHaveLength(2);
    expect(callAt(calls, 1).key).toBe("k");

    callAt(calls, 1).resolve(2);
    await loading;
    await flush();
    expect(calls).toHaveLength(2);
    expect(family.snapshot("k").data).toBe(2);
    stop();
  });

  it("still shares one request between concurrent loads after an invalidate in flight", async () => {
    const { calls, fetcher } = controlledFetcher<number>();
    const family = new QueryFamily(fetcher);
    const stop = observe(family, "k");

    const first = family.load("k");
    family.invalidate("k");
    const second = family.load("k");
    const third = family.load("k");
    await flush();
    expect(calls).toHaveLength(1);

    callAt(calls, 0).resolve(1);
    await flush();
    expect(calls).toHaveLength(2);

    callAt(calls, 1).resolve(2);
    await Promise.all([first, second, third]);
    await flush();
    expect(calls).toHaveLength(2);
    stop();
  });

  it("fetches immediately when nothing is in flight", async () => {
    const { calls, fetcher } = controlledFetcher<number>();
    const family = new QueryFamily(fetcher);
    const stop = observe(family, "k");

    const loading = family.load("k");
    callAt(calls, 0).resolve(1);
    await loading;
    await flush();
    expect(calls).toHaveLength(1);

    family.invalidate("k");
    await flush();
    expect(calls).toHaveLength(2);
    expect(callAt(calls, 1).key).toBe("k");

    callAt(calls, 1).resolve(2);
    await flush();
    expect(family.snapshot("k").data).toBe(2);
    expect(calls).toHaveLength(2);
    stop();
  });
});
