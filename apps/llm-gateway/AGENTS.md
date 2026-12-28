# apps/llm-gateway

Env and commands are in `README.md`. The engine is `infra/llm`.

- **One process per trace id.** The 8 characters after `tr_` are the process
  that made it, and each process holds an advisory lock on them. Orphan
  recovery marks a trace only when it can take that lock.
- **Queue slots and `maxConcurrent` are per process.** During a release both
  containers admit; rate and token windows are in Postgres and stay exact.
- **The response is not created until something must be sent** (`channel.ts`).
  An answer or refusal quicker than the keepalive keeps its status; a slower one
  is already a 200, and the failure travels in the body. The trace records the
  failure's status either way.
- Bun's `fetch` gives up after five minutes of silence. The engine call sets
  `timeout: false`; a cold prompt takes longer.
- **The stall clock only sees what the socket takes** (`highWaterMark: 0`).
  Up to 8 MB is read ahead of a slow caller so the engine slot frees anyway.
- Regex scorers run in a `bun -e` child. `worker.terminate()` cannot stop a
  running match, and the leftover thread hangs the process at exit.
- **The request counter is taken before the body is read**, so routes call
  `limits.admit` and the pipeline refunds what it then rejects.
- **Eval requests are exempt from `maxQueue` and `queueTimeoutMs`**, or traffic
  would be scored as the model failing.
- Migrations are found relative to `dist/` (`/app/drizzle` in the image,
  `packages/llm-core/drizzle` in the repo).
- Config is cached for 4 s, unknown models included.
