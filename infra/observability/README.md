# infra/observability

Plan 038 phase 7: Prometheus, Loki, Alloy, Alertmanager, Grafana and exporters.
Compose file: `infra/compose/docker-compose.observability.yml` (host network,
loopback only, `observability.slice`). Nothing here is deployed.

| Path | What |
|---|---|
| `prometheus/prometheus.yml` | scrape jobs, 90 d / 40 GB retention flags are in the compose file |
| `rules/recording.yml`, `rules/alerts.yml` | recording rules, alert rules |
| `alertmanager/alertmanager.yml` | page / warn routes, Better Stack heartbeat |
| `loki/loki.yml`, `alloy/config.alloy` | logs, 30 d retention |
| `grafana/` | provisioned datasources; dashboards as code in `grafana/dashboards` |
| `../systemd/observability.slice` | `CPUWeight=200`, `MemoryMax=4G` |

Data: Prometheus on LV `metrics` (`/mnt/ssd/prometheus`, 40 GiB cap), Loki on
`/mnt/disks/hdd8/system/loki`, Grafana/Alertmanager/Alloy state and the
textfile dir under `/var/lib/observability`. Config is the only thing in DR.

## Alert policy

Two severities: `page` (every channel: API webhook for feed + push, Slack
webhook, email; repeats 4 h) and `warn` (API feed + email; repeats 24 h). The
old per-rule cooldowns collapse into those two repeat intervals.

Alerts must be actionable, symptom-based, quiet during the Sunday 02:00 UTC
reboot (Forge also creates a silence), deploys, DR jobs and builds, and not
duplicate Better Stack. CPU, load, memory-used and swap-in-use are deliberately
not alerted.

## Decision table (old `alert_rules` seeds, 19 not 17)

| Old rule | Decision | New | Reason |
|---|---|---|---|
| swap in use | drop | none | Swap resident is not actionable; thrash and OOM are the symptoms |
| swap thrashing | change | `SwapThrashing` warn, 10 m | Not a page; `MemoryPressureSustained` is |
| file descriptors high | change | `HostFileDescriptorsHigh` 80 %, 10 m | Less flap |
| api process fds high | change | `ApiFileDescriptorsHigh` warn, 10 m | Leak is slow; needs API `/metrics` |
| postgres connections high | keep | `PostgresConnectionsHigh` page | Refusals are imminent |
| postgres idle in transaction | change | `PostgresIdleInTransaction` 30 m | Deploys hold sessions briefly |
| mongodb connections high | keep | `MongodbConnectionsHigh` page | The 2026-07-28 outage |
| mongodb queue backing up | change | `MongodbQueueBackingUp` warn, 10 m | Connections rule is the page |
| redis clients high | drop | none (`EngineDown` covers redis) | 400 clients is far below maxclients |
| load per core high | drop | none | Builds spike it; cause-noise |
| inbound connections spike | drop | none | Nothing to do; no exporter equivalent |
| forge host unreachable | change | `DeployAgentDown` page | Prometheus dies with the box; Better Stack covers reachability |
| forge host rebooted | change | `NodeRebooted` warn, skips Sunday 02:00 UTC hour | Planned reboot |
| forge cpu temperature high | merge | `CpuTemperatureHigh` > 90 C, 10 m | One rule instead of two |
| forge cpu temperature critical | merge | (above) | Same |
| forge runtime disk low | change | `DiskAlmostFull` page (>92 %), `DiskFillsWithin6h` page, `DiskFillsWithin24h` warn, `FilesystemFillThreshold` | `predict_linear` warns early |
| forge build disk low | merge | (above; `/` is D2) | Same rules, all filesystems |
| forge memory high | drop | none | Page cache; replaced by `OomKilled`, `MemoryPressureSustained` |
| swap in use (forge) | drop | none | Duplicate of the Pi rule |

New (plan 040 section 6, symptom-based): `EngineDown`, `OomKilled`,
`MemoryPressureSustained`, `MountMissing`, `SmartFailing`, `NvmeWearHigh`,
`DiskErrorsRising`, `OffsiteCopyAging`/`OffsiteCopyStale`,
`OffsiteDriveLowSpace`, `LocalCaptureStale`, `WalArchiveLag`, `Watchdog`.

Series that do not exist yet, so their rules cannot fire until supplied: the
API's `/metrics` (`process_open_fds`, `process_max_fds`, job `api`), the agent's
`/metrics` (job `deploy-agent`), Caddy's `metrics` option, and the DR tooling's
`deniz_dr_offsite_last_push_timestamp_seconds`, `deniz_dr_offsite_free_ratio`,
`deniz_dr_capture_last_success_timestamp_seconds{profile}`,
`deniz_dr_wal_lag_seconds` (textfile collector). The Alertmanager API webhook
(`api-webhook-url`) is an endpoint the API does not have yet. smartctl and
database exporter metric names are from memory: check them against live
`/metrics` at rollout.

## Rollout (phase 7; starts after the 0b flatten)

1. Host prep: install `observability.slice`; create the `metrics` LV mount, the
   Loki dir and `/var/lib/observability/{alertmanager,grafana,alloy,textfile}`;
   chown them to 65534, 10001 (loki), 472 (grafana).
2. Secrets under `/etc/forge/observability/{prometheus,alertmanager}/` (file
   names are in the two configs), plus `.env.observability`: `OPS_ALERT_EMAIL_*`,
   `GRAFANA_OAUTH_CLIENT_*`, `POSTGRES_EXPORTER_DSN`, `MONGODB_EXPORTER_URI`,
   `REDIS_EXPORTER_*`. Create the grafana client on auth.denizlg24.com.
3. Refresh every image digest in the compose file, then
   `docker compose -f docker-compose.observability.yml --env-file .env.observability up -d`.
4. Point the `deploy-agent` target at `AGENT_BIND_ADDRESS`; add the Caddy
   `metrics` option; add Grafana to Caddy (`grafana.denizlg24.com` to 127.0.0.1:3300).
5. Ship the API and agent `/metrics`, the API Alertmanager webhook, and the DR
   textfile exporter. Create the Better Stack heartbeat (OpenTofu).
6. Run in parallel with the old engine. Forge's Observability pages stay on the
   old store until the parallel run passes.
7. Gate: 30 days. Each kept, changed or merged rule (every row above with a new
   PromQL rule) is fired once on purpose and agrees
   with the old engine. New rules are fired once on purpose; there is nothing
   to compare. Dropped and merged rules are not gated. Then drop
   `metrics_samples` and `alert_rules` and retire the API alert engine.

Validate locally: `promtool check rules rules/*.yml`, `promtool check config`,
`amtool check-config` (render the two `__..__` addresses first), `docker compose config`.
`promtool test rules` cases belong in CI with the rollout.
