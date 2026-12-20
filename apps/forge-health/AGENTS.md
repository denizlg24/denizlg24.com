# apps/forge-health — the Forge health sentinel

A compiled Bun daemon on the Forge host (`forge-health.service`, not a
deployment). It exists so a busy Forge reads as slow, not down: the deploy
agent's `/healthz` contacts Docker and the disks live inside the process that
also orchestrates builds, and the API's 5 s timeout against it fired "Service
down: forge" 18 times.

- **`GET /healthz` never calls out.** It answers from the last sample, 200 for
  ok/degraded/starting and 503 for down. A sampler loop (`SAMPLE_INTERVAL_MS`,
  10 s) probes Docker (`/_ping` on the socket, 3 s), the agent's `/healthz`
  (8 s), optionally Caddy (`EDGE_URL`) and cloudflared (`TUNNEL_READY_URL`),
  and reads `/proc/pressure/*`, meminfo and loadavg. Ticks never overlap; a
  skipped one counts in `overruns`.
- **Verdicts are history-based** (`src/verdict.ts`). A success over its budget
  is `slow`; one failure is degraded; hard failures go down after 3
  consecutive samples; timeouts taken while the host is under pressure
  (memory some >= 10, cpu some >= 50, io full >= 10) go down only after 6. A
  run containing any hard failure or an unpressured timeout uses 3. Overall is
  down only when docker or the agent is; edge and tunnel can only degrade;
  a snapshot older than 3 intervals is degraded.
- **It is the only active prober on the box** (plan 045). Beyond the host
  sampler, every area is a `CheckGroup` (`src/group.ts`) with its own interval,
  timer and no-overlap guard, so a slow area never delays another; each uses
  `judgeCheck`. Groups exist only when configured (`src/checks-config.ts`,
  `src/build-groups.ts`): postgres `select 1`, mongo `ping` + mongot `/ready`,
  redis `PING` per instance, meili `/health`, S3 canary PUT/GET/DELETE (Bun's
  SigV4 client), storage (storage-metadata's health-only socket `/run/deniz-cloud/storage-metadata-health.sock`,
  0666, `GET /healthz` and nothing else, because the main socket's group can
  read family files; mount presence: st_dev
  differs from the parent's, plus the fstype in `/proc/mounts` when named),
  the second cloudflared tunnel, picron, the API `/healthz`, the API's deep
  transaction (60 s) and the sites (30 s). Engines and host run at 10 s.
  Connections are built lazily, reused across samples and bounded by
  `runProbe`'s timeout; a failed Redis, Postgres or Mongo ping closes and drops
  the client so the next sample builds a new one (Bun's Redis client stops
  reconnecting after its retries). One `stat` per mount path is ever
  outstanding, so a hung mount cannot drain the thread pool.
- **Not probed, by design:** backup/WAL age, units and timers, disk fill,
  SMART. Those are Prometheus metrics with thresholds, and alerting is
  Alertmanager.
- **Credentials come from `$CREDENTIALS_DIRECTORY/<name>`**, imported by
  `ImportCredential=forge-health.*` (systemd >= 254; Forge runs Ubuntu 24.04,
  systemd 255) from `/etc/credstore/forge-health.<name>`. A missing file is not a
  start failure, which `LoadCredential=` would be. The `*_CREDENTIAL` env keys
  hold the full name (`forge-health.postgres-url`) and each file holds a
  connection URL (S3: JSON key pair). Never the vault or the API. The two bearer tokens may also be
  inline env values.
- **Sites** come from the API (`GET /healthz/status/forge-health/sites`, bearer
  `FORGE_HEALTH_API_TOKEN`): live production slots, probed at the container's
  loopback port and through Caddy with the primary domain's `Host`
  (`<name>#container`, `<name>#edge`, `name` being the primary domain or else the
  target's name; a 404 on the edge check is a hard failure, since Caddy answers
  it for an unrouted host). The last good list is written to
  `$FORGE_HEALTH_STATE_DIR/sites.json` and used when the API is down.
- **Outputs:** `/healthz` is unchanged (host summary, never calls out).
  `GET /v1/snapshot` (bearer `FORGE_HEALTH_READ_TOKEN`, schema
  `forgeHealthSnapshotSchema`) carries every check by area, each with its own
  `sampledAt`; a check not re-sampled in 3 intervals reads degraded.
  `GET /metrics` is Prometheus text: `forge_health_check_up` (0 only for a
  `down` verdict, so it inherits the debounce and pressure hold),
  `_latency_seconds`, `_consecutive_failures`, labelled `area`/`check`, plus PSI
  gauges. `FORGE_HEALTH_HEARTBEAT_URL` (Better Stack) is pinged after each
  completed host sample, fire-and-forget.
- **Isolation is the feature.** `infra/systemd/forge-health.slice` reserves
  memory (`MemoryLow=256M`, `MemoryMax=512M`) and carries max CPU/IO weight; the unit has `OOMScoreAdjust=-900`
  and deliberately no `Requires=` on docker or the agent. Keep this process
  free of anything that does work on the host.
- **`infra/systemd/forge.slice` must stay.** `forge-health.slice` nests under
  it by name and cgroup v2 caps a child's memory protection at its parent's, so
  without it the reservation above does nothing.
- **Config is validated at start** (`src/config.ts`): `FORGE_HEALTH_HOST` must
  be loopback or Tailscale CGNAT. Example env in
  `infra/systemd/forge-health.env.example`, installed by hand to
  `/etc/forge/health.env`.
- **The wire contract is `forgeHealthSchema`** in
  `packages/schemas/src/cloud/forge-health.ts`; the API reads it via
  `FORGE_HEALTH_URL` (`interpretForgeSentinel` in `apps/api/src/ops/forge-health-sentinel.ts`).
- **Release** is `release-forge-health.yml`, installed through the
  `--install-forge-health` mode of `forge-agent-install`. The host runs the
  previously installed script, so the first rollout needs a deploy-agent
  release (or a manual copy of the script) first. A failed health gate rolls
  back the previous unit files as well as the binary.
