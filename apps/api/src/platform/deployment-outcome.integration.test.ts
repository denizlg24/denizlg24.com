import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  DEPLOYMENT_PHASES,
  DEPLOYMENT_STATUSES,
  type DeploymentPhase,
  type DeploymentStatus,
} from "@repo/schemas/cloud";
import {
  type DeploymentFailureCode,
  type DeploymentFeedItem,
  deploymentFeedItemSchema,
} from "@repo/schemas/platform";
import { z } from "zod";

import {
  createDeployHost,
  type DeploymentSeed,
  INSTALLATION,
} from "./deploy-host.test-support";
import { FakeGithub } from "./fake-github.test-support";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * see `createDeployHost` for what is truncated and which boundaries are faked.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const SHA = "ab".repeat(20);
const SITE = "outcomes";
const SECRET = "hunter2-canary-value";

const feedPageSchema = z.object({ value: z.array(deploymentFeedItemSchema) });

interface Case {
  label: string;
  seed: Omit<DeploymentSeed, "id" | "sha" | "at">;
  terminal: boolean;
  code: DeploymentFailureCode | null;
}

const OOM = "Container exceeded its 7919 MB memory ceiling and was killed";
const EXITED = "Container exited before it became healthy";

const CASES: Case[] = [
  ...(["queued", "building", "deploying"] as const).flatMap((status) => [
    { label: status, seed: { status }, terminal: false, code: null },
    {
      label: `${status} with an error left from before`,
      seed: { status, error: EXITED },
      terminal: false,
      code: null,
    },
  ]),
  { label: "ready", seed: { status: "ready" }, terminal: true, code: null },
  {
    label: "ready with a stored error",
    seed: { status: "ready", error: `backup failed: ${SECRET}` },
    terminal: true,
    code: null,
  },
  {
    label: "superseded after it had been ready",
    seed: { status: "superseded", readyAt: 5 },
    terminal: true,
    code: null,
  },
  {
    label: "superseded before it was ready",
    seed: { status: "superseded", readyAt: null },
    terminal: true,
    code: "superseded",
  },
  {
    label: "superseded before it was ready, with a stored error",
    seed: { status: "superseded", readyAt: null, error: EXITED },
    terminal: true,
    code: "superseded",
  },
  {
    label: "cancelled",
    seed: { status: "cancelled" },
    terminal: true,
    code: "cancelled",
  },
  {
    label: "cancelled with a stored error",
    seed: { status: "cancelled", error: OOM },
    terminal: true,
    code: "cancelled",
  },
  {
    label: "interrupted",
    seed: { status: "interrupted" },
    terminal: true,
    code: "agent_lost",
  },
  {
    label: "interrupted with a stored error",
    seed: { status: "interrupted", error: `agent died near ${SECRET}` },
    terminal: true,
    code: "agent_lost",
  },
  ...(
    [
      [OOM, "out_of_memory"],
      [
        "Container exceeded its 256 MB memory ceiling and was killed",
        "out_of_memory",
      ],
      [EXITED, "container_exited"],
      ["Health check did not answer within 7919s", "health_check_failed"],
      ["Health check did not answer within 5s", "health_check_failed"],
      ["Health check kept answering HTTP 503 for 90s", "health_check_failed"],
      ["Health check kept answering HTTP 404 for 600s", "health_check_failed"],
      ["The deploy target no longer exists", "target_missing"],
      [null, "deployment_failed"],
      ["", "deployment_failed"],
      ["nixpacks exited with code 1", "deployment_failed"],
      [
        `Build failed: DATABASE_URL=postgres://app:${SECRET}@db:5432/app refused`,
        "deployment_failed",
      ],
      [`step 4/9\n${"x".repeat(5_000)}\n${SECRET}`, "deployment_failed"],
    ] satisfies [string | null, DeploymentFailureCode][]
  ).map(
    ([error, code]): Case => ({
      label: `failed with ${error === null ? "no error" : JSON.stringify(error.slice(0, 60))}`,
      seed: { status: "failed", error },
      terminal: true,
      code,
    }),
  ),
  {
    label: "failed after it had been ready",
    seed: { status: "failed", error: OOM, readyAt: 5 },
    terminal: true,
    code: "out_of_memory",
  },
];

describeDb("a deployment's outcome through /platform/v1", () => {
  const host = createDeployHost({
    databaseUrl: DATABASE_URL,
    group: "outcomes",
    github: new FakeGithub([
      {
        id: INSTALLATION,
        login: "denizlg24",
        type: "User",
        selection: "all",
        suspendedAt: null,
        repos: [
          {
            owner: "denizlg24",
            name: "outcomes",
            pushedAt: "2026-12-01T00:00:00Z",
            branches: { main: SHA },
          },
        ],
      },
    ]),
  });

  const caseId = (index: number) =>
    `0c0e0000-0001-4000-8000-${String(index).padStart(12, "0")}`;
  const phaseId = (index: number) =>
    `0c0e0000-0002-4000-8000-${String(index).padStart(12, "0")}`;
  const PHASES: { status: DeploymentStatus; phase: DeploymentPhase | null }[] =
    [
      { status: "queued", phase: null },
      ...DEPLOYMENT_PHASES.map((phase) => ({
        status:
          phase === "backing-up" ? ("ready" as const) : ("building" as const),
        phase,
      })),
    ];

  beforeAll(async () => {
    await host.setUp();
    const target = await host.createSite(SITE, { name: "outcomes" });
    await host.setHistory(target, [
      ...CASES.map(({ seed }, index) => ({
        ...seed,
        id: caseId(index),
        sha: SHA,
        at: index,
      })),
      ...PHASES.map(({ status, phase }, index) => ({
        id: phaseId(index),
        status,
        phase,
        sha: SHA,
        at: 1_000 + index,
      })),
    ]);
  });

  afterAll(async () => {
    await host.tearDown();
  });

  async function raw(path: string): Promise<string> {
    const response = await host.call(path);
    const text = await response.text();
    expect(`${response.status} ${text.slice(0, 300)}`).toStartWith("200 ");
    return text;
  }

  async function one(id: string): Promise<DeploymentFeedItem> {
    return deploymentFeedItemSchema.parse(
      JSON.parse(await raw(`/deployments/${id}`)),
    );
  }

  const LIST = "/deployments?limit=100";

  for (const [index, { label, seed, terminal, code }] of CASES.entries()) {
    test(`${label}: ${terminal ? "terminal" : "not terminal"}, failure ${code}`, async () => {
      const item = await one(caseId(index));
      expect(item.status).toBe(seed.status);
      expect(item.terminal).toBe(terminal);
      expect(item.failure?.code ?? null).toBe(code);
      if (item.failure !== null)
        expect(item.failure.message.trim()).not.toBe("");
    });
  }

  test("every status is covered", () => {
    expect([...new Set(CASES.map(({ seed }) => seed.status))].sort()).toEqual(
      [...DEPLOYMENT_STATUSES].sort(),
    );
  });

  test("the phase is the run's own, null before it has one", async () => {
    const read = await Promise.all(
      PHASES.map((_, index) => one(phaseId(index))),
    );
    expect(read.map(({ status, phase }) => ({ status, phase }))).toEqual(
      PHASES,
    );
  });

  test("a single deployment equals its entry in the list", async () => {
    const { value } = feedPageSchema.parse(JSON.parse(await raw(LIST)));
    expect(value).toHaveLength(CASES.length + PHASES.length);
    for (const entry of value) expect(await one(entry.id)).toEqual(entry);
  });

  test("a code always carries the same message", async () => {
    const { value } = feedPageSchema.parse(JSON.parse(await raw(LIST)));
    const messages = new Map<DeploymentFailureCode, Set<string>>();
    for (const { failure } of value) {
      if (failure === null) continue;
      const seen = messages.get(failure.code) ?? new Set();
      messages.set(failure.code, seen.add(failure.message));
    }
    expect([...messages.keys()].sort()).toEqual([
      "agent_lost",
      "cancelled",
      "container_exited",
      "deployment_failed",
      "health_check_failed",
      "out_of_memory",
      "superseded",
      "target_missing",
    ]);
    for (const [code, seen] of messages)
      expect({ code, messages: seen.size }).toEqual({ code, messages: 1 });
  });

  /** The fragments that show up in the list or in any single deployment. */
  async function leaked(fragments: string[]): Promise<string[]> {
    const bodies = [
      await raw(LIST),
      ...(await Promise.all(
        CASES.map((_, index) => raw(`/deployments/${caseId(index)}`)),
      )),
    ];
    return fragments.filter((fragment) => {
      const quoted = JSON.stringify(fragment).slice(1, -1);
      return bodies.some((body) => body.includes(quoted));
    });
  }

  test("no secret, figure or build output of a stored error is in either response", async () => {
    expect(
      await leaked([
        SECRET,
        "7919",
        "postgres://",
        "DATABASE_URL",
        "nixpacks",
        "xxxxxxxxxx",
        "backup failed",
      ]),
    ).toEqual([]);
  });

  test("no stored error is repeated verbatim in either response", async () => {
    const stored = CASES.flatMap(({ seed }) =>
      seed.error ? [seed.error] : [],
    );
    expect(await leaked([...new Set(stored)])).toEqual([]);
  });

  test("a matching phrase wrapped in log output leaks none of it", async () => {
    const id = "0c0e0000-0003-4000-8000-000000000001";
    const target = await host.target(SITE);
    const [, seeded] = await host.setHistory(target.id, [
      { status: "queued", sha: SHA, at: 0 },
      {
        id,
        status: "failed",
        error: `${EXITED}\nlast output: API_KEY=${SECRET}`,
        sha: SHA,
        at: 1,
      },
    ]);
    expect(seeded).toBe(id);
    const text = (await raw(`/deployments/${id}`)) + (await raw(LIST));
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("last output");
  });
});
