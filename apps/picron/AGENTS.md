# apps/picron — the cron executor

A Go module (`module picron`), not a bun workspace. Moved in from the
standalone `denizlg24/picron` repo on 2026-12-10 (archived; history in
`_archive/picron`). CI: the `picron` job in `ci.yml` runs
`go test -race`, `go vet` and `gofmt`.

## Where it runs

- **Today:** pi-cloud as `picron.service` (`picron.service` here is that unit
  verbatim). User `picron`, binary `/usr/local/bin/picron`, env
  `/etc/picron/picron.env` (`HOST` 127.0.0.1, `PORT` 3012, `DB_PATH`, `JWT_SECRET`,
  `ADMIN_USER`, `ADMIN_PASS`), data `/var/lib/picron`. It is reached publicly
  at `picron.denizlg24.com` through the DR tunnel. Its SQLite and binary are
  in the `pi` DR profile (`infra/dr/config/pi.allowlist`).
- **On the single server** it is a host service in `platform.slice` (plan
  038). It must stay on the host: platform site jobs resolve to
  `127.0.0.1:<published port>`. Its public hostname goes away.
- **Build:** `make host` gives a static linux/amd64 binary. The SQLite driver
  is pure Go (`modernc.org/sqlite`), so no CGO is needed.
- **Release:** `release-picron.yml` on a push to `main`, behind the `forge`
  approval. `infra/scripts/install-picron.sh` puts the previous binary back when
  the new one does not answer. The host's clock is `Etc/UTC`, so
  legacy jobs (column default `UTC`) keep their times.

## Two kinds of job

- **Legacy jobs** store the whole request (url, method, headers, body). These
  are the 25 production jobs, still managed from web's resource capability
  UI. Created through `POST /api/jobs`, they default to `concurrency: allow`.
- **Resolver jobs** (`resolver_url` set) belong to the platform's
  `Deniz.Scheduler/jobs` (plan 045 and its "Contract" section; API side in
  `apps/api` and `packages/cloud-core/src/platform/scheduler`).
  - They store no request. Before each attempt picron gets a
    `client_credentials` token, POSTs `{trigger, attempt}` to the resolver and
    fires the answer.
  - The resolved URL, headers and body never reach SQLite, logs or errors.
  - `resolver_url` must match `PICRON_RESOLVER_ORIGIN`, both on write and at
    fire time, so a leaked admin login cannot point picron's token at another
    host.
  - Managed only through `/api/jobs/by-external-id/{id}`, keyed by the
    platform resource id.

## Wire facts the API depends on

- **History.** It is `[]models.Run`: `id` and `status` (`success`, `failed`,
  `resolve_failed`, `skipped`), plus `http_status`, `attempt`, `trigger`,
  `response` and the nested `attempts`.
  - It never returns `run_id`/`outcome`; those are row columns.
  - A resolver failure has no `http_status`. Only its error says
    `resolver returned 4xx`, and a 4xx is never retried.
- **Cron.** robfig v3 `ParseStandard`. Weekdays are 0–6. A day field is a
  wildcard only when it is `*` or `?`. The zone comes only from the
  `timezone` column (`CRON_TZ=` in an expression is refused on the external
  routes).
- **DST.** A job never fires twice in one wall-clock minute, which covers the
  fall-back hour. Spring-forward skips are accepted.
- **Trigger.** It answers 202, or 409 `{"status":"skipped"}` under
  `concurrency: skip`. Upsert answers 201 on create and 200 on update.
- **`/metrics`.** It is unauthenticated, but only for loopback, private and
  CGNAT peers with no proxy or Cloudflare headers. Tunnel traffic always
  carries `Cf-Ray`, so it gets 404.
