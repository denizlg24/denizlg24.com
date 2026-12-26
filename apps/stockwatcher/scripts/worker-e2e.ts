/**
 * Spawns the bundled worker against DATABASE_URL, queues jobs straight into
 * stockwatcher_jobs and checks they come back: a compute that needs no market
 * data, a script that throws, the per-user running limit, /healthz, and that
 * enqueuing, one at a time or all at once, returns the identical job already
 * there and refuses a user's sixth.
 *
 *   bun run worker:build && bun --env-file=.env.local scripts/worker-e2e.ts
 */
import { randomUUID } from "node:crypto";
import postgres from "postgres";

Bun.plugin({
  name: "server-only",
  setup(build) {
    build.module("server-only", () => ({ contents: "", loader: "js" }));
  },
});

const { enqueue, QueueFullError } = await import("@/lib/jobs/queue");

const url = process.env.DATABASE_URL;
if (!url) throw new Error("Set DATABASE_URL.");
const port = 3391;
const sql = postgres(url, { max: 2, onnotice: () => {} });
const user = `e2e:${randomUUID()}`;
const neighbour = `e2e:${randomUUID()}`;
const repeater = `e2e:${randomUUID()}`;
const users = [user, neighbour, repeater];
const newUser = () => {
  const id = `e2e:${randomUUID()}`;
  users.push(id);
  return id;
};

const worker = Bun.spawn(["node", "dist/worker.mjs"], {
  env: {
    ...process.env,
    PORT: String(port),
    WORKER_CONCURRENCY: "4",
    ALERT_MONITOR: "0",
    BROKER_SYNC: "0",
  },
  stdout: "inherit",
  stderr: "inherit",
});

const failures: string[] = [];
const check = (ok: boolean, label: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
  if (!ok) failures.push(label);
};

async function waitFor<T>(
  probe: () => Promise<T | undefined>,
  ms: number,
  every = 250,
): Promise<T | undefined> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await probe().catch(() => undefined);
    if (value !== undefined) return value;
    await Bun.sleep(every);
  }
  return undefined;
}

async function queue(code: string, userId = user) {
  const id = randomUUID();
  await sql`
    INSERT INTO stockwatcher_jobs
      (id, kind, user_id, payload, status, max_attempts, run_after, created_at)
    VALUES (${id}, 'compute', ${userId},
      ${sql.json({ request: {}, code })}, 'queued', 2, now(), now())`;
  await sql.notify("stockwatcher_jobs_queued", "compute");
  return id;
}

type Row = {
  status: string;
  result: { ok: boolean; json?: string; error?: string } | null;
  started: Date | null;
  finished: Date | null;
};

const settled = (id: string) =>
  waitFor(async () => {
    const [row] = await sql<Row[]>`
      SELECT status, result, created_at AS started, finished_at AS finished
      FROM stockwatcher_jobs WHERE id = ${id}`;
    return row && (row.status === "done" || row.status === "dead")
      ? row
      : undefined;
  }, 30_000);

try {
  const healthy = await waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/healthz`);
    return response.ok ? true : undefined;
  }, 20_000);
  check(healthy === true, "/healthz answers 200");

  const sum = await settled(await queue("return ta.sum([1, 2, 3.5]);"));
  check(
    sum?.status === "done" &&
      sum.result?.ok === true &&
      sum.result.json === "6.5",
    "compute job returns the script's value",
  );

  const thrown = await settled(await queue('throw new Error("boom");'));
  check(
    thrown?.status === "done" &&
      thrown.result?.ok === false &&
      Boolean(thrown.result.error?.includes("boom")),
    "a failing script is a result, not a retry",
  );

  const slow = "let x = 0; for (let i = 0; i < 4e7; i++) x += i; return x > 0;";
  const ids = await Promise.all([queue(slow), queue(slow), queue(slow)]);
  const other = await queue(slow, neighbour);
  let most = 0;
  let passedWaiting = false;
  const finished = await waitFor(
    async () => {
      const [row] = await sql<
        { running: number; waiting: number; left: number; other: string }[]
      >`
      SELECT
        COUNT(*) FILTER (WHERE id = ANY(${ids}::uuid[])
          AND status = 'running')::int AS running,
        COUNT(*) FILTER (WHERE id = ANY(${ids}::uuid[])
          AND status = 'queued')::int AS waiting,
        COUNT(*) FILTER (WHERE id = ANY(${ids}::uuid[])
          AND status IN ('queued', 'running'))::int AS left,
        MAX(status) FILTER (WHERE id = ${other}) AS other
      FROM stockwatcher_jobs`;
      if (!row) return undefined;
      most = Math.max(most, row.running);
      if (row.running === 2 && row.waiting === 1 && row.other !== "queued")
        passedWaiting = true;
      return row.left === 0 ? true : undefined;
    },
    30_000,
    20,
  );
  check(
    finished === true && most === 2,
    `one user has at most two jobs running (saw ${most})`,
  );
  check(passedWaiting, "another user's job starts while a third one waits");
  const done = await Promise.all([...ids, other].map(settled));
  check(
    done.every((row) => row?.status === "done"),
    "a user's queued jobs all finish",
  );

  // No worker takes this kind, so its jobs keep the status they are given.
  const idle = "e2e-idle";
  const payload = { request: { symbol: "AAPL" }, code: "return 1;" };
  const again = (kind = idle, body = payload, userId = repeater) =>
    enqueue(kind, body, { userId });
  const queued = await again();
  check((await again()) === queued, "an identical queued job is returned");
  check(
    (await again(idle, { ...payload, code: "return 2;" })) !== queued,
    "a different payload gets its own job",
  );
  check(
    (await again(idle, payload, neighbour)) !== queued,
    "a different user gets their own job",
  );
  check(
    (await again(`${idle}-2`)) !== queued,
    "a different kind gets its own job",
  );
  const [{ count } = { count: 0 }] = await sql<{ count: number }[]>`
    SELECT COUNT(*)::int AS count FROM stockwatcher_jobs
    WHERE user_id = ${repeater} AND kind = ${idle}
      AND payload = ${sql.json(payload)}`;
  check(count === 1, "a repeated enqueue adds no row");

  const work = { ...payload, code: slow };
  const live = await again("compute", work);
  const running = await waitFor(
    async () => {
      const [row] = await sql<{ status: string }[]>`
      SELECT status FROM stockwatcher_jobs WHERE id = ${live}`;
      return row?.status === "running" ? true : undefined;
    },
    10_000,
    20,
  );
  const repeated = await again("compute", work);
  const [during] = await sql<{ status: string }[]>`
    SELECT status FROM stockwatcher_jobs WHERE id = ${live}`;
  check(
    running === true && during?.status === "running" && repeated === live,
    "an identical running job is returned",
  );
  check(
    (await settled(live))?.status === "done" &&
      (await again("compute", work)) === live,
    "an identical job that just finished is returned",
  );

  const failing = { ...payload, code: 'throw new Error("boom");' };
  const failed = await again("compute", failing);
  const outcome = await settled(failed);
  check(
    outcome?.result?.ok === false &&
      (await again("compute", failing)) !== failed,
    "an identical job whose script failed is not returned",
  );

  const finish = (status: string, secondsAgo: number) => sql`
    UPDATE stockwatcher_jobs
    SET status = ${status},
      result = ${sql.json({ ok: true, json: "1" })},
      finished_at = now() - ${secondsAgo} * interval '1 second'
    WHERE id = ${queued}`;
  await finish("done", 4 * 60 + 45);
  check((await again()) === queued, "a job done under 5 min ago is returned");
  await finish("dead", 1);
  const retried = await again();
  check(retried !== queued, "a job that died is not returned");
  await sql`DELETE FROM stockwatcher_jobs WHERE id = ${retried}`;
  await finish("done", 5 * 60 + 15);
  check((await again()) !== queued, "a job done over 5 min ago is not");

  const jobsOf = async (userId: string) => {
    const rows = await sql<{ id: string }[]>`
      SELECT id FROM stockwatcher_jobs WHERE user_id = ${userId}`;
    return rows.map((row) => row.id);
  };
  const variant = (index: number) => ({ ...payload, code: `return ${index};` });

  let single = true;
  for (let round = 0; round < 10; round++) {
    const userId = newUser();
    const same = await Promise.all(
      Array.from({ length: 8 }, () => again(idle, payload, userId)),
    );
    const rows = await jobsOf(userId);
    if (new Set(same).size !== 1 || rows.length !== 1 || rows[0] !== same[0])
      single = false;
  }
  check(single, "simultaneous identical enqueues share one job and one row");

  let capped = true;
  let refusals = true;
  for (let round = 0; round < 10; round++) {
    const userId = newUser();
    const burst = await Promise.allSettled(
      Array.from({ length: 9 }, (_, index) =>
        again(idle, variant(index), userId),
      ),
    );
    const accepted = burst.flatMap((entry) =>
      entry.status === "fulfilled" ? [entry.value] : [],
    );
    const rows = await jobsOf(userId);
    if (new Set(accepted).size !== 5 || rows.length !== 5) capped = false;
    if (
      !burst.every(
        (entry) =>
          entry.status === "fulfilled" ||
          entry.reason instanceof QueueFullError,
      )
    )
      refusals = false;
  }
  check(capped, "nine simultaneous different enqueues leave exactly five jobs");
  check(refusals, "the enqueues over the limit fail with QueueFullError");

  const refused = (body: typeof payload, userId: string) =>
    again(idle, body, userId).then(
      () => false,
      (error: unknown) => error instanceof QueueFullError,
    );
  const full = newUser();
  const held: string[] = [];
  for (let index = 0; index < 5; index++)
    held.push(await again(idle, variant(index), full));
  await sql`
    UPDATE stockwatcher_jobs
    SET status = 'running', worker = 'e2e', attempts = 1,
      lease_until = now() + interval '10 minutes'
    WHERE id = ANY(${held.slice(0, 2)}::uuid[])`;
  check(
    await refused(variant(5), full),
    "two running and three waiting jobs refuse a sixth",
  );
  check(
    (await again(idle, variant(4), full)) === held[4],
    "a full queue still returns an identical job",
  );
  await sql`
    UPDATE stockwatcher_jobs
    SET status = 'done', finished_at = now(),
      result = ${sql.json({ ok: true, json: "1" })}
    WHERE id = ${held[0] ?? null}`;
  check(
    !(await refused(variant(5), full)),
    "a finished job makes room for another",
  );

  const crowd = Array.from({ length: 8 }, newUser);
  const [apart, blocked] = await Promise.all([
    Promise.all(crowd.map((userId) => again(idle, payload, userId))),
    refused(variant(6), full),
  ]);
  const owned = await Promise.all(crowd.map(jobsOf));
  check(
    blocked &&
      new Set(apart).size === crowd.length &&
      owned.every(
        (rows, index) => rows.length === 1 && rows[0] === apart[index],
      ),
    "simultaneous identical enqueues by different users each get their own",
  );

  const [left, right] = [newUser(), newUser()];
  const bursts = await Promise.all(
    [left, right].flatMap((userId) =>
      Array.from({ length: 5 }, (_, index) => refused(variant(index), userId)),
    ),
  );
  check(
    bursts.every((full) => !full) &&
      (await jobsOf(left)).length === 5 &&
      (await jobsOf(right)).length === 5,
    "two users can each fill their own five at the same time",
  );
} finally {
  worker.kill("SIGTERM");
  await worker.exited;
  await sql`DELETE FROM stockwatcher_jobs WHERE user_id = ANY(${users})`;
  await sql.end();
}

if (failures.length) {
  console.error(`${failures.length} failed`);
  process.exit(1);
}
console.log("all passed");
process.exit(0);
