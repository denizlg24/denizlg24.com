# Worker, queue and schedules

- **`STOCKWATCHER_WORKER=1` on web** (with `DATABASE_URL`) sends compute runs to the
  `stockwatcher_jobs` queue and turns off web's in-process schedulers
  (`instrumentation.ts`). Without it everything runs in each web container. Add a new
  schedule in both places.
- The worker is its own site: `Dockerfile.worker`, `infra-worker/`. Its bundle must not
  import Next (`lib/auth`, `lib/admin`); the build fails if it does. Check it with
  `bun run worker:build && bun --env-file=.env.local scripts/worker-e2e.ts`.
- A schedule fires once per period across all workers through a
  `stockwatcher_schedules` row, not a lock.
- **The time budgets nest; change them together**: script 15 s, compute's data 150 s,
  web's wait on a job 210 s, chat turn 540 s, credit hold 15 min.
- Scripts run on a worker thread (`sandbox-thread.ts`). On the main one a long script
  stops the heartbeat and loses its lease.
- The chat stream writes a comment every 15 s of silence (`lib/sse.ts`), because
  Cloudflare drops a response that is silent for about 100 s.

## Routines (`lib/routine-runner.ts`)

- A routine is a scheduled chat turn with the same credit budget, minus the tools that
  drive the UI or wait for an answer.
- A run is claimed by writing `lastRun` through the workspace revision **before** the model
  is called, so two containers never answer one slot. A slot missed by downtime runs
  once; slots missed while paused are skipped.
- Routine runs are missing from the admin log on purpose: `recordRun` is in `lib/admin`.
- `bun --env-file=.env.local scripts/routines-e2e.ts` runs one against the real gateway.
