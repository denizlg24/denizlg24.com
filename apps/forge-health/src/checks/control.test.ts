import { describe, expect, it } from "bun:test";

import type { FetchLike } from "../probes";
import { deepTransactionProbe, describeDeepResult } from "./control";

const DEEP_URL = "http://127.0.0.1:3000/healthz/status/forge-health/deep";
const TOKEN = "d".repeat(40);
const AT = "2026-12-10T12:00:00.000Z";

type DepStatus = "ok" | "degraded" | "down";

function deepBody(
  checks: Record<string, DepStatus>,
  errors: Record<string, string> = {},
): {
  status: DepStatus;
  timestamp: string;
  checks: Record<
    string,
    { status: DepStatus; latencyMs: number; error: string | null }
  >;
} {
  const statuses = Object.values(checks);
  const status: DepStatus = statuses.includes("down")
    ? "down"
    : statuses.includes("degraded")
      ? "degraded"
      : "ok";
  return {
    status,
    timestamp: AT,
    checks: Object.fromEntries(
      Object.entries(checks).map(([name, value]) => [
        name,
        { status: value, latencyMs: 12, error: errors[name] ?? null },
      ]),
    ),
  };
}

const PASSING = deepBody({
  postgres: "ok",
  mongodb: "ok",
  redis: "ok",
  posix: "ok",
  objectStorage: "ok",
  search: "ok",
  storageProtocol: "ok",
});

const POSTGRES_DOWN = deepBody(
  {
    postgres: "down",
    mongodb: "ok",
    redis: "ok",
    posix: "ok",
    objectStorage: "ok",
    search: "ok",
    storageProtocol: "ok",
  },
  { postgres: "connection refused" },
);

function messageOf(result: ReturnType<typeof describeDeepResult>): string {
  return result.kind === "ok" ? "" : result.message;
}

describe("describeDeepResult", () => {
  it("reads a 200 with every check passing as ok", () => {
    expect(describeDeepResult(200, PASSING)).toEqual({ kind: "ok" });
  });

  it("reads a 503 as hard and names the failing dependency", () => {
    const result = describeDeepResult(503, POSTGRES_DOWN);
    expect(result.kind).toBe("hard");
    expect(messageOf(result)).toContain("postgres");
  });

  it("does not name the dependencies that passed", () => {
    const message = messageOf(describeDeepResult(503, POSTGRES_DOWN));
    expect(message).not.toContain("mongodb");
    expect(message).not.toContain("redis");
  });

  it("reads a failing check as hard even on a 200", () => {
    const result = describeDeepResult(200, POSTGRES_DOWN);
    expect(result.kind).toBe("hard");
    expect(messageOf(result)).toContain("postgres");
  });

  it("names every failing dependency", () => {
    const message = messageOf(
      describeDeepResult(
        503,
        deepBody({ postgres: "down", objectStorage: "down", redis: "ok" }),
      ),
    );
    expect(message).toContain("postgres");
    expect(message).toContain("objectStorage");
  });

  it("reads a 503 with an unreadable body as hard", () => {
    expect(describeDeepResult(503, "<html>Bad Gateway</html>").kind).toBe(
      "hard",
    );
  });

  it("reads a 503 with no body as hard", () => {
    expect(describeDeepResult(503, null).kind).toBe("hard");
  });
});

function recording(respond: () => Promise<Response>): {
  fetch: FetchLike;
  calls: { url: string; authorization: string | null }[];
} {
  const calls: { url: string; authorization: string | null }[] = [];
  return {
    calls,
    fetch: async (input, init) => {
      calls.push({
        url: input,
        authorization: new Headers(init?.headers).get("authorization"),
      });
      return respond();
    },
  };
}

describe("deepTransactionProbe", () => {
  it("is ok when the deep transaction answers 200 with passing checks", async () => {
    const fake = recording(async () => Response.json(PASSING));
    const outcome = await deepTransactionProbe(
      DEEP_URL,
      async () => TOKEN,
      fake.fetch,
    )();
    expect(outcome.kind).toBe("ok");
  });

  it("sends the bearer token to the deep URL", async () => {
    const fake = recording(async () => Response.json(PASSING));
    await deepTransactionProbe(DEEP_URL, async () => TOKEN, fake.fetch)();
    expect(fake.calls).toEqual([
      { url: DEEP_URL, authorization: `Bearer ${TOKEN}` },
    ]);
  });

  it("is hard on a 503 and names the failing dependency", async () => {
    const fake = recording(async () =>
      Response.json(POSTGRES_DOWN, { status: 503 }),
    );
    const outcome = await deepTransactionProbe(
      DEEP_URL,
      async () => TOKEN,
      fake.fetch,
    )();
    expect(outcome.kind).toBe("hard");
    expect(outcome.kind === "hard" ? outcome.message : "").toContain(
      "postgres",
    );
  });

  it("is hard when a check fails behind a 200", async () => {
    const fake = recording(async () => Response.json(POSTGRES_DOWN));
    const outcome = await deepTransactionProbe(
      DEEP_URL,
      async () => TOKEN,
      fake.fetch,
    )();
    expect(outcome.kind).toBe("hard");
  });

  it("is hard when the API refuses the connection", async () => {
    const outcome = await deepTransactionProbe(
      DEEP_URL,
      async () => TOKEN,
      async () => {
        throw new TypeError("Unable to connect");
      },
    )();
    expect(outcome.kind).toBe("hard");
  });
});
