<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Status page

Collects once a minute (`/api/collect`, called by picron with `STATUS_CRON_SECRET`) and
renders the public page and `/admin`. Its database is separate from the platform's.
Design: `docs/internal/plans/022-status-incident-rules-and-agent.md`; operator side:
`docs/internal/runbooks/status-incident-agent.md`.

## Collector

- **It runs on the host it watches.** Better Stack is the outside view. `/healthz` is 503
  while the snapshot is stale, so the container healthcheck probes `/robots.txt`.
- A new app is one `catalog.ts` entry plus its `appOrigins` line (`internalOrigins` when only
  the container network reaches it).
- **The forge-health sentinel is the only source for `edge`, `scheduler` and `smb`**
  (`lib/forge-health.ts`, `STATUS_FORGE_HEALTH_URL` and `_TOKEN`). A new sentinel area needs
  a line in `areaEvidence`, or it is only a collector warning.
- **One failed observation is a degradation, three in a row an outage** (`confirmStatus`).
  A service failing four minutes in five reads `degraded` and opens no incident. Samples
  store `status` (confirmed) and `observed` (raw).
- Better Stack's `down` is sticky between its checks, so it counts as `degraded` whenever our
  own evidence has a fresh pass and no failure.
- A dependency degrades its dependents only through its *confirmed* outage, so that pass
  runs after confirmation.
- Maintenance is applied in the collector, so a window never builds a down streak.

## Incidents and triage

- **Incidents are derived here** (`planIncidents`), not mirrored from Better Stack, whose
  incidents are evidence only. Heartbeats never open one. An incident does not force a
  tile red.
- An automatic incident starts one triage run on web, unless one of its services had a run in
  the last hour or the fast model (`lib/jev.ts`) reads it as clearly transient. Doubt
  always starts the run.
- `code` incidents escalate to a GitHub issue and then a fixer (`lib/fix.ts`): a local-model
  run queued through web (`apps/agent-runner/AGENTS.md`, "Incident fixes"), else the
  "Incident fixer" Claude Code routine. Only `NOT_CONFIGURED` falls back; any other
  failure may already have queued a run. `STATUS_FIX_AGENT` pins one.
- The routine is fired through its API trigger, because no GitHub issue event can start one.
  Its tools are limited by `permitted_tools`, not `allowed_tools`: every other connector
  tool is otherwise callable without approval.
- Missing credentials skip each step silently; the incident still opens.

## Backups

- The `pi` profile is the platform's data on Forge; the page calls it "Databases & files".
  Jobs in `RETIRED_BACKUP_JOBS` are hidden and their late reports acknowledged.
- Two reporters share one host, so each `/etc/deniz-status/<profile>.json` needs its own
  `stateDirectory`, or one shows the other's last success.
- `apps/recovery-drive` posts to `/api/drive` with `STATUS_RECOVERY_DRIVE_TOKEN`. Pushes to
  the drive are a separate job, `offsite`.

## Admin

- Server actions and `app/api/admin/*` share `lib/admin-ops.ts`; every write goes through it
  and is audited. The MCP server is one of its callers.
- Public pages live in `app/(public)` so the admin can have the `@repo/console` shell.
- To review locally without touching production: dev Mongo in `STATUS_MONGODB_URI`, the local
  API in `STATUS_CLOUD_API_URL` and `STATUS_AUTH_ISSUER`, a local confidential client
  (redirect `http://localhost:3007/auth/callback`, resource `http://localhost:3001`), then
  POST `/api/collect` once a minute.
