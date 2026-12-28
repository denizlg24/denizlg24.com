# apps/picron: the cron executor

A Go module, not a bun workspace. It runs on the Forge host as `picron.service` with
SQLite in `/var/lib/picron` and env in `/etc/picron/picron.env`. It stays on the host
because platform site jobs resolve to `127.0.0.1:<published port>`.

`release-picron.yml` ships the binary behind the `forge` approval and rolls back one
that does not answer. It does not ship the unit: `forge-platform-install` does.

## Two kinds of job

- **Legacy jobs** store the whole request. Web's resource capability UI manages them,
  and they default to `concurrency: allow`.
- **Resolver jobs** (`resolver_url` set) belong to `Deniz.Scheduler/jobs`; the API side
  is in `apps/api/src/platform/AGENTS.md`. They store no request: before each attempt
  picron asks the resolver and fires the answer.
  - The resolved URL, headers and body must never reach SQLite, logs or errors.
  - `resolver_url` must match `PICRON_RESOLVER_ORIGIN` on write and when firing, so a
    leaked admin login cannot send picron's token elsewhere.
  - Manage them only through `/api/jobs/by-external-id/{id}`.

## What the API depends on

- **History rows** carry `status` (`success`, `failed`, `resolve_failed`, `skipped`),
  never the column names `run_id` and `outcome`. A resolver failure has no
  `http_status`; only its error text says `resolver returned 4xx`, and a 4xx is never
  retried.
- **Cron is robfig v3 `ParseStandard`**, which `packages/schemas/src/platform/cron.ts`
  mirrors. The zone comes only from `timezone`; `CRON_TZ=` is refused.
- **A job never fires twice in one wall-clock minute**, which covers the autumn hour.
  Spring skips are accepted.
- **Trigger** answers 202, or 409 with `{"status":"skipped"}`. Upsert answers 201 on
  create and 200 on update.
- **`/metrics` has no login**, only for private peers and never through a proxy or the
  tunnel (`forwardedHeaders`).
