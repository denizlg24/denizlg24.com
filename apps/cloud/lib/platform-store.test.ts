import { describe, expect, test } from "bun:test";
import { ApiError } from "@repo/cloud-ui/api-error";

import { createQuery, QueryFamily } from "./platform-store";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A family whose every fetch waits for the test to settle it. */
function controlled<T>() {
  const pending: Deferred<T>[] = [];
  const family = new QueryFamily<T>(() => {
    const next = deferred<T>();
    pending.push(next);
    return next.promise;
  });
  const last = (): Deferred<T> => {
    const entry = pending.at(-1);
    if (!entry) throw new Error("no fetch started");
    return entry;
  };
  return { family, pending, last };
}

describe("QueryFamily prime during an in-flight load", () => {
  test("the in-flight load's result is discarded and the primed value stays", async () => {
    const { family, last } = controlled<string>();
    const loading = family.load("site-a");
    family.prime("site-a", "primed");
    last().resolve("fetched");
    await loading;

    const state = family.snapshot("site-a");
    expect(state.data).toBe("primed");
    expect(state.error).toBeNull();
    expect(state.code).toBeNull();
    expect(state.status).toBeNull();
  });

  test("the in-flight load's error is discarded and the primed value stays", async () => {
    const { family, last } = controlled<string>();
    const loading = family.load("site-b");
    family.prime("site-b", "primed");
    last().reject(new ApiError("SITE_NOT_FOUND", "gone", 404));
    await loading.catch(() => {});

    const state = family.snapshot("site-b");
    expect(state.data).toBe("primed");
    expect(state.error).toBeNull();
    expect(state.code).toBeNull();
    expect(state.status).toBeNull();
  });

  test("priming one key does not discard a load in flight for another", async () => {
    const { family, pending } = controlled<string>();
    const loadA = family.load("a");
    const loadB = family.load("b");
    family.prime("a", "primed-a");
    const [fetchA, fetchB] = pending;
    fetchA?.resolve("fetched-a");
    fetchB?.resolve("fetched-b");
    await Promise.all([loadA, loadB]);

    expect(family.snapshot("a").data).toBe("primed-a");
    expect(family.snapshot("b").data).toBe("fetched-b");
  });
});

describe("QueryFamily error code", () => {
  test("a failed load exposes the API error code", async () => {
    const { family, last } = controlled<string>();
    const loading = family.load("k");
    last().reject(new ApiError("SITE_NOT_FOUND", "no such site", 404));
    await loading.catch(() => {});

    const state = family.snapshot("k");
    expect(state.code).toBe("SITE_NOT_FOUND");
    expect(state.status).toBe(404);
    expect(state.error).not.toBeNull();
  });

  test("a later successful load resets code to null", async () => {
    const { family, last } = controlled<string>();
    const failing = family.load("k");
    last().reject(new ApiError("SITE_NOT_FOUND", "no such site", 404));
    await failing.catch(() => {});
    expect(family.snapshot("k").code).toBe("SITE_NOT_FOUND");

    const retry = family.load("k", true);
    last().resolve("found");
    await retry;

    const state = family.snapshot("k");
    expect(state.data).toBe("found");
    expect(state.code).toBeNull();
    expect(state.error).toBeNull();
  });

  test("a prime after a failure resets code to null", async () => {
    const { family, last } = controlled<string>();
    const failing = family.load("k");
    last().reject(new ApiError("CONFLICT", "busy", 409));
    await failing.catch(() => {});
    expect(family.snapshot("k").code).toBe("CONFLICT");

    family.prime("k", "primed");

    const state = family.snapshot("k");
    expect(state.data).toBe("primed");
    expect(state.code).toBeNull();
    expect(state.error).toBeNull();
  });

  test("a second failure replaces the first failure's code", async () => {
    const { family, last } = controlled<string>();
    const first = family.load("k");
    last().reject(new ApiError("CONFLICT", "busy", 409));
    await first.catch(() => {});

    const second = family.load("k", true);
    last().reject(new ApiError("INTERNAL", "boom", 500));
    await second.catch(() => {});

    expect(family.snapshot("k").code).toBe("INTERNAL");
    expect(family.snapshot("k").status).toBe(500);
  });
});

interface Held {
  name: string;
}

/**
 * A family that hands out a fresh value per fetch, settled by the test, and
 * records every dispose by value name.
 */
function lifecycleFamily(
  options: { group?: (key: string) => string; evictUnused?: boolean } = {},
) {
  const disposed: string[] = [];
  const pending: Deferred<Held>[] = [];
  const family = createQuery<Held>(
    () => {
      const next = deferred<Held>();
      pending.push(next);
      return next.promise;
    },
    {
      dispose: (data) => {
        disposed.push(data.name);
      },
      ...options,
    },
  );
  /** Starts a load of `key` and settles it with a value named `name`. */
  const loadAs = async (key: string, name: string, force = true) => {
    const loading = family.load(key, force);
    const fetch = pending.at(-1);
    if (!fetch) throw new Error("no fetch started");
    fetch.resolve({ name });
    await loading;
  };
  const listen = (key: string) => family.subscribe(key, () => {});
  return { family, disposed, pending, loadAs, listen };
}

describe("QueryFamily dispose on replacement", () => {
  test("a replaced value is disposed at once when nobody is subscribed", async () => {
    const { family, disposed, loadAs } = lifecycleFamily();
    await loadAs("k", "v1", false);
    await loadAs("k", "v2");
    expect(disposed).toEqual(["v1"]);
    expect(family.snapshot("k").data?.name).toBe("v2");
  });

  test("a replaced value is not disposed while its key has a subscriber", async () => {
    const { disposed, loadAs, listen } = lifecycleFamily();
    listen("k");
    await loadAs("k", "v1", false);
    await loadAs("k", "v2");
    expect(disposed).toEqual([]);
  });

  test("a value retired under a subscriber is disposed on the next replacement", async () => {
    const { disposed, loadAs, listen } = lifecycleFamily();
    listen("k");
    await loadAs("k", "v1", false);
    await loadAs("k", "v2");
    await loadAs("k", "v3");
    expect(disposed).toContain("v1");
    expect(disposed).not.toContain("v3");
  });

  test("a retired value is disposed when the last subscriber leaves", async () => {
    const { family, disposed, loadAs, listen } = lifecycleFamily();
    const leave = listen("k");
    await loadAs("k", "v1", false);
    await loadAs("k", "v2");
    leave();
    expect(disposed).toEqual(["v1"]);
    expect(family.snapshot("k").data?.name).toBe("v2");
  });

  test("a retired value survives until the last of several subscribers leaves", async () => {
    const { disposed, loadAs, listen } = lifecycleFamily();
    const leaveA = listen("k");
    const leaveB = listen("k");
    await loadAs("k", "v1", false);
    await loadAs("k", "v2");
    leaveA();
    expect(disposed).toEqual([]);
    leaveB();
    expect(disposed).toEqual(["v1"]);
  });

  test("without evictUnused the current value is kept when the last subscriber leaves", async () => {
    const { family, disposed, loadAs, listen } = lifecycleFamily();
    const leave = listen("k");
    await loadAs("k", "v1", false);
    leave();
    expect(disposed).toEqual([]);
    expect(family.snapshot("k").data?.name).toBe("v1");
  });

  test("a prime replacing an unread value disposes the old one", async () => {
    const { family, disposed, loadAs } = lifecycleFamily();
    await loadAs("k", "v1", false);
    family.prime("k", { name: "primed" });
    expect(disposed).toEqual(["v1"]);
    expect(family.snapshot("k").data?.name).toBe("primed");
  });

  test("a subscriber on one key does not hold another key's replaced value", async () => {
    const { disposed, loadAs, listen } = lifecycleFamily();
    listen("other");
    await loadAs("k", "v1", false);
    await loadAs("k", "v2");
    expect(disposed).toEqual(["v1"]);
  });
});

describe("QueryFamily dispose of a discarded fetch", () => {
  test("a fetch result discarded because a prime landed first is disposed", async () => {
    const { family, disposed, pending } = lifecycleFamily();
    const loading = family.load("k");
    family.prime("k", { name: "primed" });
    pending.at(-1)?.resolve({ name: "fetched" });
    await loading;
    expect(disposed).toEqual(["fetched"]);
    expect(family.snapshot("k").data?.name).toBe("primed");
  });
});

describe("QueryFamily group", () => {
  const byPrefix = (key: string): string => key.split(":")[0] ?? key;

  test("loading a newer key disposes and removes an unread older key of the group", async () => {
    const { family, disposed, loadAs } = lifecycleFamily({ group: byPrefix });
    await loadAs("g:1", "one", false);
    await loadAs("g:2", "two", false);
    expect(disposed).toEqual(["one"]);
    expect(family.snapshot("g:1").data).toBeUndefined();
    expect(family.snapshot("g:2").data?.name).toBe("two");
  });

  test("keys of another group are untouched", async () => {
    const { family, disposed, loadAs } = lifecycleFamily({ group: byPrefix });
    await loadAs("h:1", "other", false);
    await loadAs("g:1", "one", false);
    await loadAs("g:2", "two", false);
    expect(disposed).toEqual(["one"]);
    expect(family.snapshot("h:1").data?.name).toBe("other");
  });

  test("a still-subscribed older key survives a newer key's load", async () => {
    const { family, disposed, loadAs, listen } = lifecycleFamily({
      group: byPrefix,
    });
    listen("g:1");
    await loadAs("g:1", "one", false);
    await loadAs("g:2", "two", false);
    expect(disposed).toEqual([]);
    expect(family.snapshot("g:1").data?.name).toBe("one");
  });

  test("a superseded older key is disposed once its last subscriber leaves", async () => {
    const { family, disposed, loadAs, listen } = lifecycleFamily({
      group: byPrefix,
    });
    const leave = listen("g:1");
    await loadAs("g:1", "one", false);
    await loadAs("g:2", "two", false);
    leave();
    expect(disposed).toEqual(["one"]);
    expect(family.snapshot("g:1").data).toBeUndefined();
    expect(family.snapshot("g:2").data?.name).toBe("two");
  });
});

describe("QueryFamily evictUnused", () => {
  test("the last unsubscribe disposes the current value and drops the entry", async () => {
    const { family, disposed, loadAs, listen } = lifecycleFamily({
      evictUnused: true,
    });
    const leave = listen("k");
    await loadAs("k", "v1", false);
    leave();
    expect(disposed).toEqual(["v1"]);
    expect(family.snapshot("k").data).toBeUndefined();
  });

  test("an unsubscribe that leaves another subscriber disposes nothing", async () => {
    const { family, disposed, loadAs, listen } = lifecycleFamily({
      evictUnused: true,
    });
    const leaveA = listen("k");
    listen("k");
    await loadAs("k", "v1", false);
    leaveA();
    expect(disposed).toEqual([]);
    expect(family.snapshot("k").data?.name).toBe("v1");
  });

  test("the entry is kept while a fetch is in flight", async () => {
    const { family, disposed, pending, listen } = lifecycleFamily({
      evictUnused: true,
    });
    const leave = listen("k");
    const loading = family.load("k");
    leave();
    pending.at(-1)?.resolve({ name: "late" });
    await loading;
    expect(disposed).not.toContain("late");
    expect(family.snapshot("k").data?.name).toBe("late");
  });
});

describe("QueryFamily disposes each value exactly once", () => {
  test("replacements, primes, a discarded fetch and departures never dispose twice", async () => {
    const { family, disposed, pending, loadAs, listen } = lifecycleFamily({
      evictUnused: true,
    });
    const leaveA = listen("k");
    const leaveB = listen("k");
    await loadAs("k", "v1", false);
    await loadAs("k", "v2");
    await loadAs("k", "v3");
    const racing = family.load("k", true);
    family.prime("k", { name: "primed" });
    pending.at(-1)?.resolve({ name: "discarded" });
    await racing;
    leaveA();
    leaveB();
    family.invalidate("k");

    const counts = new Map<string, number>();
    for (const name of disposed) counts.set(name, (counts.get(name) ?? 0) + 1);
    for (const [, count] of counts) expect(count).toBe(1);
    expect([...counts.keys()].sort()).toEqual(
      ["discarded", "primed", "v1", "v2", "v3"].sort(),
    );
  });
});
