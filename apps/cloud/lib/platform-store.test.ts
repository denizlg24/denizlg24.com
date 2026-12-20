import { describe, expect, test } from "bun:test";
import { ApiError } from "@repo/cloud-ui/api-error";

import { QueryFamily } from "./platform-store";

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
