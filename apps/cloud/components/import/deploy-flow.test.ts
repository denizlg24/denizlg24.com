import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  spyOn,
  test,
} from "bun:test";
import type { Operation } from "@repo/schemas/platform";

import { createSiteBody, type ImportForm } from "@/lib/console/import-model";
import {
  type DeployProgress,
  type DeployRequest,
  type DeployStep,
  runImportDeploy,
  type SiteRetry,
} from "./deploy-flow";

const GROUP = "shop";
const SITE = "storefront";
const SITE_ID = `/resourceGroups/${GROUP}/providers/Deniz.Web/sites/${SITE}`;
const CREATE_OP = "11111111-1111-4111-8111-111111111111";
const RESUMED_OP = "22222222-2222-4222-8222-222222222222";

const FORM: ImportForm = {
  owner: "denizlg24",
  repo: "shop",
  branch: "main",
  rootDirectory: "",
  framework: null,
  projectSlug: "shop",
  overrides: {
    installCommand: { enabled: false, value: "" },
    buildCommand: { enabled: false, value: "" },
    startCommand: { enabled: false, value: "" },
    dockerfilePath: { enabled: false, value: "" },
  },
  healthPath: "/",
  memoryReservationMb: 256,
  memoryLimitMb: null,
  cpuLimit: 1,
};

function operation(id: string, status: Operation["status"]): Operation {
  const settled = status === "Succeeded";
  return {
    id,
    status,
    action: "Deniz.Web/sites/write",
    target: SITE_ID,
    group: GROUP,
    caller: "portal",
    startedAt: "2026-12-20T10:00:00.000Z",
    endedAt: settled ? "2026-12-20T10:00:05.000Z" : null,
    error: null,
  };
}

function request(siteRetry: SiteRetry | null): DeployRequest {
  return {
    group: GROUP,
    newGroupTags: null,
    siteId: SITE_ID,
    site: SITE,
    body: createSiteBody(FORM, {}),
    done: new Set<DeployStep>(["group"]),
    siteRetry,
  };
}

interface Recorded {
  method: string;
  url: URL;
  headers: Headers;
}

type Route = (call: Recorded) => Response | null;

let calls: Recorded[] = [];
let route: Route = () => null;
let restore: () => void = () => {};

function urlOf(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function fail(status: number): Response {
  return Response.json(
    { error: { code: "TEST_UNAVAILABLE", message: "unavailable" } },
    { status },
  );
}

beforeEach(() => {
  calls = [];
  route = () => null;
  const fake: typeof fetch = Object.assign(
    async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      const call: Recorded = {
        method:
          init?.method ?? (input instanceof Request ? input.method : "GET"),
        url: new URL(urlOf(input), "http://localhost"),
        headers: new Headers(
          init?.headers ??
            (input instanceof Request ? input.headers : undefined),
        ),
      };
      calls.push(call);
      return route(call) ?? fail(500);
    },
    { preconnect: globalThis.fetch.preconnect },
  );
  const spy = spyOn(globalThis, "fetch").mockImplementation(fake);
  restore = () => spy.mockRestore();
});

afterEach(() => {
  restore();
  jest.useRealTimers();
});

const isSitePut = (call: Recorded) =>
  call.method === "PUT" && call.url.pathname.endsWith(SITE_ID);
const isOperationRead = (id: string) => (call: Recorded) =>
  call.method === "GET" && call.url.pathname.endsWith(`/operations/${id}`);

/** The create is accepted with an operation that has already settled. */
const acceptCreate: Route = (call) =>
  isSitePut(call)
    ? Response.json(
        { operation: operation(CREATE_OP, "Succeeded"), resource: null },
        { status: 202 },
      )
    : null;

async function run(
  siteRetry: SiteRetry | null,
): Promise<{ progress: DeployProgress[] }> {
  const progress: DeployProgress[] = [];
  await runImportDeploy(request(siteRetry), (p) => {
    progress.push(structuredClone(p));
  });
  return { progress };
}

function siteReached(progress: DeployProgress[], status: string): boolean {
  return progress.some((p) => p.steps.site === status);
}

describe("runImportDeploy site step", () => {
  test("a first attempt creates the site with If-None-Match: *", async () => {
    route = acceptCreate;
    const { progress } = await run(null);
    const puts = calls.filter(isSitePut);
    expect(puts).toHaveLength(1);
    expect(puts[0]?.headers.get("If-None-Match")).toBe("*");
    expect(siteReached(progress, "done")).toBe(true);
  });

  test("a replace retry re-creates the site without If-None-Match", async () => {
    route = acceptCreate;
    const { progress } = await run({ kind: "replace" });
    const puts = calls.filter(isSitePut);
    expect(puts).toHaveLength(1);
    expect(puts[0]?.headers.has("If-None-Match")).toBe(false);
    expect(siteReached(progress, "done")).toBe(true);
  });

  test("a resume retry skips the create and polls the given operation", async () => {
    route = (call) =>
      isOperationRead(RESUMED_OP)(call)
        ? Response.json(operation(RESUMED_OP, "Succeeded"))
        : null;
    const { progress } = await run({ kind: "resume", operationId: RESUMED_OP });
    expect(calls.filter(isSitePut)).toHaveLength(0);
    expect(calls.some(isOperationRead(RESUMED_OP))).toBe(true);
    expect(siteReached(progress, "done")).toBe(true);
  });

  test("a resume retry fails the site step with the operation's own failure", async () => {
    const failed: Operation = {
      ...operation(RESUMED_OP, "Failed"),
      endedAt: "2026-12-20T10:00:05.000Z",
      error: { code: "BUILD_CONFIG_INVALID", message: "bad config" },
    };
    route = (call) =>
      isOperationRead(RESUMED_OP)(call) ? Response.json(failed) : null;
    const progress: DeployProgress[] = [];
    const result = await runImportDeploy(
      request({ kind: "resume", operationId: RESUMED_OP }),
      (p) => {
        progress.push(structuredClone(p));
      },
    );
    expect(result).toEqual({ failed: "site" });
    expect(calls.filter(isSitePut)).toHaveLength(0);
    expect(progress.at(-1)?.steps.site).toBe("failed");
  });
});

describe("runImportDeploy unreadable status", () => {
  const flush = async () => {
    for (let i = 0; i < 50; i++) await Promise.resolve();
  };

  async function drive(untilMs: number, state: { settled: boolean }) {
    let elapsed = 0;
    while (elapsed < untilMs && !state.settled) {
      await flush();
      jest.advanceTimersByTime(500);
      elapsed += 500;
    }
    await flush();
    return elapsed;
  }

  test("status reads failing for more than 30 s end the site step as STATUS_UNREADABLE", async () => {
    jest.useFakeTimers();
    route = (call) => (isOperationRead(RESUMED_OP)(call) ? fail(503) : null);
    const retry: SiteRetry = { kind: "resume", operationId: RESUMED_OP };
    const progress: DeployProgress[] = [];
    const state = { settled: false };
    const outcome: {
      result: { deploymentId: string } | { failed: DeployStep } | null;
    } = { result: null };
    void runImportDeploy(request(retry), (p) => {
      progress.push(structuredClone(p));
    }).then((r) => {
      state.settled = true;
      outcome.result = r;
    });

    await drive(60_000, state);

    expect(state.settled).toBe(true);
    expect(outcome.result).toEqual({ failed: "site" });
    const last = progress.at(-1);
    expect(last?.steps.site).toBe("failed");
    expect(last?.error?.code).toBe("STATUS_UNREADABLE");
    expect(calls.filter(isSitePut)).toHaveLength(0);
  });

  test("status reads failing for under 30 s do not end the site step", async () => {
    jest.useFakeTimers();
    route = (call) => (isOperationRead(RESUMED_OP)(call) ? fail(503) : null);
    const retry: SiteRetry = { kind: "resume", operationId: RESUMED_OP };
    const progress: DeployProgress[] = [];
    const state = { settled: false };
    void runImportDeploy(request(retry), (p) => {
      progress.push(structuredClone(p));
    }).then(() => {
      state.settled = true;
    });

    await drive(25_000, state);

    expect(state.settled).toBe(false);
    expect(siteReached(progress, "failed")).toBe(false);
    expect(calls.filter(isOperationRead(RESUMED_OP)).length).toBeGreaterThan(1);

    route = (call) =>
      isOperationRead(RESUMED_OP)(call)
        ? Response.json(operation(RESUMED_OP, "Succeeded"))
        : null;
    await drive(60_000, state);

    expect(siteReached(progress, "done")).toBe(true);
    expect(progress.some((p) => p.error?.code === "STATUS_UNREADABLE")).toBe(
      false,
    );
  });

  test("a failed read while creating counts toward the 30 s budget the same way", async () => {
    jest.useFakeTimers();
    route = (call) => {
      if (isSitePut(call))
        return Response.json(
          { operation: operation(CREATE_OP, "Accepted"), resource: null },
          { status: 202 },
        );
      if (isOperationRead(CREATE_OP)(call)) return fail(503);
      return null;
    };
    const retry: SiteRetry = { kind: "replace" };
    const progress: DeployProgress[] = [];
    const state = { settled: false };
    void runImportDeploy(request(retry), (p) => {
      progress.push(structuredClone(p));
    }).then(() => {
      state.settled = true;
    });

    await drive(60_000, state);

    expect(state.settled).toBe(true);
    expect(progress.at(-1)?.steps.site).toBe("failed");
    expect(progress.at(-1)?.error?.code).toBe("STATUS_UNREADABLE");
  });

  test("a create whose status reads fail for under 30 s keeps polling and then finishes", async () => {
    jest.useFakeTimers();
    let readable = false;
    route = (call) => {
      if (isSitePut(call))
        return Response.json(
          { operation: operation(CREATE_OP, "Accepted"), resource: null },
          { status: 202 },
        );
      if (isOperationRead(CREATE_OP)(call))
        return readable
          ? Response.json(operation(CREATE_OP, "Succeeded"))
          : fail(503);
      return null;
    };
    const progress: DeployProgress[] = [];
    const state = { settled: false };
    void runImportDeploy(request(null), (p) => {
      progress.push(structuredClone(p));
    }).then(() => {
      state.settled = true;
    });

    await drive(25_000, state);

    expect(state.settled).toBe(false);
    expect(siteReached(progress, "failed")).toBe(false);
    expect(calls.filter(isOperationRead(CREATE_OP)).length).toBeGreaterThan(1);

    readable = true;
    await drive(60_000, state);

    expect(siteReached(progress, "done")).toBe(true);
    expect(progress.some((p) => p.error?.code === "STATUS_UNREADABLE")).toBe(
      false,
    );
  });
});
