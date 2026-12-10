import { describe, expect, it } from "bun:test";

import { S3_CANARY_KEY, type S3Canary, s3CanaryProbe } from "./s3";

interface Recorded {
  operation: "put" | "get" | "delete";
  key: string;
  body?: string;
}

interface FakeBucket {
  canary: S3Canary;
  log: Recorded[];
  objects: Map<string, string>;
}

function bucket(
  overrides: {
    put?: (key: string, body: string) => Promise<void>;
    get?: (key: string) => Promise<string>;
    delete?: (key: string) => Promise<void>;
  } = {},
): FakeBucket {
  const log: Recorded[] = [];
  const objects = new Map<string, string>();
  return {
    log,
    objects,
    canary: {
      put: async (key, body) => {
        log.push({ operation: "put", key, body });
        if (overrides.put) return overrides.put(key, body);
        objects.set(key, body);
      },
      get: async (key) => {
        log.push({ operation: "get", key });
        if (overrides.get) return overrides.get(key);
        const value = objects.get(key);
        if (value === undefined) throw new Error("NoSuchKey");
        return value;
      },
      delete: async (key) => {
        log.push({ operation: "delete", key });
        if (overrides.delete) return overrides.delete(key);
        objects.delete(key);
      },
    },
  };
}

function operations(log: Recorded[]): Recorded["operation"][] {
  return log.map((entry) => entry.operation);
}

describe("s3CanaryProbe", () => {
  it("passes when PUT, GET and DELETE succeed and GET returns what was PUT", async () => {
    const fake = bucket();
    const outcome = await s3CanaryProbe(fake.canary)();
    expect(outcome.kind).toBe("ok");
    expect(operations(fake.log)).toEqual(["put", "get", "delete"]);
  });

  it("uses one key for the PUT, the GET and the DELETE", async () => {
    const fake = bucket();
    await s3CanaryProbe(fake.canary)();
    const keys = new Set(fake.log.map((entry) => entry.key));
    expect(keys.size).toBe(1);
  });

  it("leaves no canary object behind after a pass", async () => {
    const fake = bucket();
    await s3CanaryProbe(fake.canary)();
    expect(fake.objects.size).toBe(0);
  });

  it("uses one fixed object key on every run", async () => {
    const fake = bucket();
    const probe = s3CanaryProbe(fake.canary);
    await probe();
    await probe();
    const keys = new Set(fake.log.map((entry) => entry.key));
    expect(fake.log.filter((entry) => entry.operation === "put").length).toBe(
      2,
    );
    expect(keys.size).toBe(1);
  });

  it("uses the key canary/forge-health", async () => {
    const fake = bucket();
    await s3CanaryProbe(fake.canary)();
    expect(S3_CANARY_KEY).toBe("canary/forge-health");
    expect(fake.log.map((entry) => entry.key)).toEqual([
      "canary/forge-health",
      "canary/forge-health",
      "canary/forge-health",
    ]);
  });

  it("uses the same key across probe instances", async () => {
    const first = bucket();
    const second = bucket();
    await s3CanaryProbe(first.canary)();
    await s3CanaryProbe(second.canary)();
    expect(first.log[0]?.key).toBe(second.log[0]?.key ?? "");
  });

  it("fails hard on a content mismatch", async () => {
    const fake = bucket({ get: async () => "something else" });
    const outcome = await s3CanaryProbe(fake.canary)();
    expect(outcome.kind).toBe("hard");
  });

  it("fails hard on an empty read-back", async () => {
    const fake = bucket({ get: async () => "" });
    expect((await s3CanaryProbe(fake.canary)()).kind).toBe("hard");
  });

  it("fails hard when the PUT fails", async () => {
    const fake = bucket({
      put: async () => {
        throw new Error("AccessDenied");
      },
    });
    const outcome = await s3CanaryProbe(fake.canary)();
    expect(outcome.kind).toBe("hard");
  });

  it("fails hard when the GET fails", async () => {
    const fake = bucket({
      get: async () => {
        throw new Error("InternalError");
      },
    });
    expect((await s3CanaryProbe(fake.canary)()).kind).toBe("hard");
  });

  it("still attempts the DELETE when the GET fails", async () => {
    const fake = bucket({
      get: async () => {
        throw new Error("InternalError");
      },
    });
    await s3CanaryProbe(fake.canary)();
    const put = fake.log.find((entry) => entry.operation === "put");
    const remove = fake.log.find((entry) => entry.operation === "delete");
    expect(remove).toBeDefined();
    expect(remove?.key).toBe(put?.key ?? "");
  });

  it("still attempts the DELETE on a content mismatch", async () => {
    const fake = bucket({ get: async () => "something else" });
    await s3CanaryProbe(fake.canary)();
    expect(operations(fake.log)).toContain("delete");
  });

  it("fails hard when the DELETE fails after a good round trip", async () => {
    const fake = bucket({
      delete: async () => {
        throw new Error("AccessDenied");
      },
    });
    expect((await s3CanaryProbe(fake.canary)()).kind).toBe("hard");
  });
});
